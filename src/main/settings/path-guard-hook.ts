import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// App-owned PreToolUse path guard. The agent's own file tools can be fenced with permission deny rules
// (see claude-config-provision), but a *shell* tool call reaches around them: an unbounded
// `find / -iname <name>` reads whatever the machine happens to hold — measured on a real isolated
// instance, it read a same-named file out of a different installation's project tree. Deny rules cannot
// express "everything except these folders", so the fence is a hook: it sees the tool call before it
// runs and refuses one whose path resolves outside the app's own roots.
//
// Failure modes that shape this file, in the same spirit as the skill-usage capture:
//  - This is a PreToolUse hook, so a non-zero exit or a deny decision BLOCKS the agent's call. A guard
//    that cannot read its own roots must therefore not guess: it allows, so a missing or unreadable
//    roots file can never brick a turn. Being wrong in the other direction is a read that the app's own
//    project-scope guard still refuses.
//  - It fences *paths*, not commands. A tool input it cannot parse (no path at all) is allowed, and
//    paths under a system prefix the command needs to run at all (interpreters, libraries, devices,
//    TLS material) are allowed too — otherwise ordinary work would break.
//  - Two shapes measured on a real machine read as a location without being one, and both are handled
//    where the token is built rather than by widening the fence: shell punctuation glued to a path
//    (`cd <data root>;` was refused *as the root itself*, one character off), and a quoted
//    regular-expression program (`awk '/^ATOM/{print}'` was refused as `/^ATOM/{print`). The decision
//    log the guard writes is where those were found — it is the surface to read after a real turn.
//  - Model-weight caches are their own named list (see RUNTIME_CACHE_PREFIXES): the app's own notebook
//    runtime downloads weights there and reads them back, they hold no project data, and refusing them
//    protected nothing while a script that computes the same path stayed out of the hook's reach by
//    design.
//  - Shell tilde forms are resolved where they can be and refused by name where they cannot: `~` and
//    `~/…` (and the Windows spelling `~\…`) against the account home, `~+` against the working
//    directory, `~-` against $OLDPWD when the hook has it; `~name` is another account's home and is
//    refused. Judging the last group as relative tokens answered "inside the roots" while the shell
//    read somewhere else.
//    Named residual: a path spelled through a shell variable (`$HOME/…`, `${X}/…`) or through command
//    substitution is never read as a path at all, so it is allowed — expanding it would mean trusting
//    the hook process's environment for what the shell will actually see.
//  - A shell *word* is decoded before it is judged: quote removal (including a quote that only covers
//    part of the word, `./..''/`), unquoted backslash escapes and `$'…'` ANSI-C escapes all change the
//    path the shell opens without needing the environment. Measured on a real machine before this:
//    `cat $'/etc/passwd'`, `cat $"/etc/passwd"`, `cat ./..\/outside/secret.txt` and
//    `cat ./..''/outside/secret.txt` were written into the decision log as a bare `allow` (no path in
//    the entry) while the shell read `/etc/passwd` or a sibling of the roots. A variable is read
//    only from a literal assignment written on the same command line (see the assignment bullet
//    below); one that comes from the environment stays literal text, as above, so this does not
//    decide that fork.
//  - A path the shell walks up inside its own spelling is judged as well: `sub/../../outside/x` is
//    the folder `../outside/x` names, but it starts with neither `/`, `~` nor `../`. Measured on a
//    real machine, `cat sub/../../outside/secret.txt` was logged as a bare allow while the shell,
//    started in the roots, read a sibling of them; the decoded word is judged and the folder it
//    lands in decides. A word carrying a URL (`://`) is left alone: it is fetched, not opened — except
//    a `file:` URL, which names a path on this machine (see the `file:` bullet below).
//  - `file:` is the one URL scheme that opens a local path. Measured on a real machine, `curl -s
//    file:///etc/passwd` printed the file while the guard wrote a bare allow: the URL exemption above
//    swallowed it. So did the one-slash form (`file:/etc/passwd`), the host spelling
//    (`file://localhost/etc/passwd`), an upper-case scheme (`FILE:///…`), a percent-encoded path
//    (`file:///etc/%70asswd`, `%2e%2e`, `%2F`) and a trailing `?x=1` or `#frag` (curl 8.7.1 opens the
//    file in every one of those spellings). The path is taken out of the URL, percent-decoded the way
//    curl decodes it, and judged by the same rules as any other word; a `file:` URL that lands inside
//    the roots (a local git remote, say) is still allowed. The same exception holds inside interpreter
//    program text: measured on a real machine, `python3 -c"…urlopen('file:///etc/passwd')…"` and
//    `node -e "…readFileSync(new URL('file:///etc/passwd'))…"` read the file while the guard wrote a
//    bare allow — the literal was skipped because it carried `://`. urllib opens the one-slash,
//    host, upper-case, percent-encoded and `#frag` spellings too (its `?x=1` spelling looks for a file
//    named `/etc/passwd?x=1`); node opens the URL-object forms but not a bare string.
//  - Words are split the way the shell splits them, and a nested command line is judged again. Quoted
//    text is one word whatever spaces it holds (`echo 'see /etc/passwd'` was refused, while
//    `cat '/etc/pa ssword'` names a real location), and the argument of a shell wrapper — `bash -c`,
//    `sh -c`, `-lc`, `eval`, nested — or of an interpreter program (`python -c`, `node -e`) is judged
//    by the same rules, because that text is another command line or the literals it opens.
//  - A command substitution is another command line and is judged as one, unquoted and inside double
//    quotes alike — single quotes keep it literal, as the shell does. Measured on a real machine:
//    `cat "$(echo /etc/passwd)"`, `cat "$(cat /etc/passwd)"` and the backtick spelling were written
//    into the decision log as a bare `allow` (no path in the entry) while the shell read /etc/passwd:
//    the quoted word kept the inner text in one piece, so no word was ever judged. `$((…))` arithmetic
//    is not a command and is skipped. Named residuals: `sudo`, `ssh host cmd`,
//    `$VAR` / `${X}` from the hook's or the shell's environment (a literal assignment written on the
//    same command line is taken — see the next bullet), and program text the interpreter builds at
//    run time.
//  - A literal assignment written on the same command line is a value the shell hands over without
//    reading any environment, so the variable it names is read from it. Measured on a real machine
//    (macOS bash 3.2.57, python 3.9.6): `X='head -1 /etc/passwd'; bash <<< "$X"` (also `<<< $X`, the
//    braced spelling, `export X='…'`, and through a second assignment `Y="$X"`), the same with
//    `python3 <<<`, `bash -c "$X"` / `sh -c "$X"` / `python3 -c "$X"`, an unquoted heredoc body
//    wherever the reference stands (its own line, `echo hi; $X`, if/then, `<<-`, a pipeline, a
//    python body's string, a prefix assignment), and a quoted heredoc body read by a shell with
//    the variable exported on that command line (`export X='…'; bash <<'EOF'` … `$X` … `EOF`,
//    also the prefix assignment, `sh`, a pipeline or a subshell group) all printed the first line
//    of /etc/passwd while the guard wrote a bare allow. In an unquoted body the shell parsing the
//    line first drops the backslash of `\$` and leaves a literal `$X`, which the reader shell then
//    expands from its own environment: `export X='head -1 /etc/passwd'; bash <<EOF` with `\$X` on
//    a line printed the first line and was a bare allow too; that second pass is taken for the
//    shell readers (the same command line, prefix assignment, sh, `cat | bash`, `<<-`, braced
//    spelling, subshell group). Only the literal right-hand side is taken (no backtick, and no `$`
//    except a reference to a name already taken); the quoted-heredoc expansion goes to a shell
//    reader only (python3 reading the same body sees the text `$X` and fails to parse it). Named
//    residuals: a variable from either environment, an exported value that is not a literal on
//    this command line, an escaped reference read by a python body (`os.system('\$X')` still runs
//    the exported value through a shell), and a body that expands into an echo line (refused,
//    though the shell would only print the text). The same value reaches `eval` through the second
//    expansion eval does itself: `X='head -1 /etc/passwd'; eval "$X"`, `eval $X` and `eval '$X'`
//    all printed the first line while the guard wrote a bare allow — the quoting stops the shell
//    parsing the line, not eval — so eval's words are expanded from the same table (the current
//    shell's, unexported names included). Named residual there: a right-hand side this table
//    never held (`X='$Y'` with Y assigned later, `X='cat /etc/$Y'`). A word written only as
//    single-quoted stretches or ANSI-C `$'…'` stretches hands its text over as written, so the `$X`
//    in `bash -c '$X'`, `bash -c $'$X'` / `bash <<< '$X'`, `bash <<< $'$X'` is expanded by the
//    child shell — whose environment holds exported names only.
//    Measured: `X='head -1 /etc/passwd'; bash -c '$X'` and `bash -c $'$X'` printed nothing while
//    the guard refused them
//    (and likewise `sh -c`, `bash -lc`, `bash -c '$X' | cat`, `if true; then bash -c '$X'; fi`,
//    `bash <<< '$X'`, `bash -c '$X' > out.txt`), and `export X='…'; export -n X; bash -c '$X'`,
//    `export X='…'; export -n X='…'` / `declare +x X='…'` followed by `bash <<'EOF' … $X … EOF` were
//    refused too since `export -n X=value` and `declare +x X=value` assign and drop the export
//    attribute at once. Those quoted words now read the exported table (the same table a
//    quoted heredoc body reads), and an unexporting assignment takes the name out of it; exported
//    names and double-quoted / unquoted words (expanded by the shell parsing the line) stay denied.
//    Measured for the ANSI-C spellings: `export X='…'; bash -c $'\\x24X'` / `bash <<< $'\\x24X'` and
//    `bash <<< $'$X'` printed the first line of /etc/passwd (the escape decodes to `$X` before the
//    child reads it) while the unexported forms printed nothing. A word mixing quoting styles
//    (`"$X"$'\\n'`, `"$X"$'wd'`) is expanded by the shell parsing the line first, then read from the
//    child's table.
//    Named residual: an ANSI-C body carrying a backslash-u or backslash-U escape (macOS bash 3.2
//    leaves the escape literal so `bash -c $'\\u0024X'` runs nothing, bash 4.2+ decodes it to `$X`
//    and prints), and a word whose text outside quotes is not one whole reference (`'$X'` next to
//    `"$Y"`).
//  - Brace expansion is the shell's first step on a word: an unquoted `{a,b}` is several words before
//    anything runs. Measured on a real machine, `cat {/etc/passwd,./x}`, `cat {/etc,}/passwd`,
//    `ls {/etc,/tmp}`, `cat {..,/tmp}/x` and `{sh,bash} -c 'cat /etc/passwd'` were a bare allow (no
//    path in the entry) while the shell read /etc/passwd — the braced spelling reads as a regular
//    expression (the head test accepts `{`), so the word was skipped and a wrapper name inside it
//    never stood on its own. The word is expanded into the words the shell will run before anything
//    is judged. Kept as written: braces inside quotes, a brace right after `$`, an escaped `\{`, the
//    `{a..z}` sequence form, and a word whose expansion needs more than BRACE_WORD_LIMIT words.
//  - `xargs` and `find -exec` needed no rule of their own: measured on a real machine,
//    `xargs cat /etc/passwd`, `xargs -0 cat /etc/passwd`, `find . -exec cat /etc/passwd \;` and
//    `find . -exec sh -c 'cat /etc/passwd' \;` are refused by the words themselves, because the
//    words after them are judged like any other. What stays open is a path the `xargs` / `-exec`
//    placeholder assembles at run time: the text it substitutes comes from stdin or from find's own
//    walk and never appears in the command line.
//  - A location can ride inside one word. `--file=/etc/passwd` and `-f/etc/passwd` hand the program
//    the same place a separate argument would spell, and `@/etc/passwd` is curl's spelling of a file
//    it reads. Measured on a real machine: `head --file=/etc/passwd`, `grep -f/etc/passwd .`,
//    `sort -o/etc/passwd /dev/null`, `dd --input=/etc/passwd`, `git --git-dir=/etc/passwd status`,
//    `curl --data-binary=@/etc/passwd https://…` and `curl -F file=@/etc/passwd https://…` were all a
//    bare allow (no path in the entry) while the program opened /etc/passwd — the word starts with a
//    dash or `@`, so it was never read as a location. Only a double-dash option's value is taken
//    (`--name=…`): after a single dash the right of `=` is usually literal text (`-DFOO=/x` is a
//    compile-time define, `-o=/x` is a file named `=/x`), and judging it would refuse ordinary work.
//  - An interpreter's program text is read whatever spelling hands it over: the flag alone with the text
//    as the next word (`python3 -c '…'`), the text glued to the flag (`python3 -c"…"`, `perl -e'…'`,
//    `ruby -e'…'`, `perl -E'…'`), a flag inside an option cluster (`python3 -uc"…"`, `perl -ne'…'`,
//    `node -pe "…"`), and node's long option (`--eval`, `--eval=…`, `--print`, `--print=…`). Measured
//    on a real machine before this, only the separated `-c` / `-e` was judged: every other spelling was
//    a bare allow while the interpreter really ran the program and read /etc/passwd. What stays out is
//    `node -e"…"` glued — node itself refuses that spelling, so no program runs. `bun -e` is read the
//    same way as node (see below). `osascript -e` program text is read too (AppleScript, or JXA with
//    -l JavaScript): its string literals are judged as paths and the command it hands to
//    `do shell script` / `doShellScript(…)` is judged as a command line — see the osascript block
//    below. Named residual there: a script file operand (osascript x.scpt) is not read.
//    `awk`'s program is the first operand, not a flag's argument: see below.
//  - bun is the same runtime language as node, so its program text is read with node's rules: measured
//    on a real machine (bun 1.3.14) before this, `bun -e 'console.log(require("fs").readFileSync(
//    "/etc/passwd","utf8"))'`, the same text behind `--eval`, `--eval=`, `-p`, `--print`, the glued
//    `-e'…'`, and a child process (`bun -e 'require("child_process").execSync("head -1 /etc/passwd")'`)
//    all ran and printed the file while the guard wrote a bare allow — bun was in no list at all, so
//    its program was an ordinary shell word. It now takes the same flags ('-e', '-p', '--eval',
//    '--print') and the same glued spelling, and its program is scanned as node's (quoted strings,
//    template literals and the code inside ${…}). `bun -pe '…'` is not an option cluster (measured:
//    bun reads the text as a file named e and runs nothing). A command string the program builds at
//    run time is the same residual node has; a command handed to child_process is judged as a
//    command line (see the named-call entry below).
//  - The string inside that program text need not be spelled with a quote character: measured on a
//    real machine, node's template literal (``readFileSync(`/etc/passwd`)``, and the same with
//    `/etc/${"passwd"}`), perl's quote-like operators (`q{/etc/passwd}`, `qq(/etc/passwd)`,
//    `qw(/etc/passwd)`) and ruby's percent literals (`%q(/etc/passwd)`, `%q{/etc/passwd}`,
//    `%w[/etc/passwd]`) all read /etc/passwd while the guard wrote a bare allow — the scan only knew
//    ' and ", so those bodies were read as code. The form is chosen by interpreter name.
//    A path a program assembles at run time (`chr()` joins, a read of an environment variable) is
//    the same residual as before.
//  - perl's regular-expression operators (m// qr// s/// tr/// y//) are read as the patterns they are,
//    not as strings: their delimiter need not be a quote, and a quote inside a pattern belongs to the
//    pattern. Measured on a real machine (perl 5.34.1) before this, each of these printed ## (the
//    first line of /etc/passwd) while the guard wrote a bare allow: `m{"}; system("head -1
//    /etc/passwd")`, the same with a single quote inside `m{}`, `qr{"}`, `s{"}{x}`, `tr{"}{x}`, and
//    `$_ =~ m{"}g; system(…)` — the quote opened a string literal in the scan, whose body swallowed
//    the call. The body is skipped as a pattern now (a regular expression is not a location), and the
//    code perl runs out of a pattern is read back as program text: (?{ ... }) and (??{ ... }) inside
//    the pattern, and the replacement of s/// when its modifiers carry e.
//  - A heredoc body is a literal on the lines after its marker: `<<~TAG` / `<<-TAG` (and `<<TAG` /
//    `<<'TAG'` / `<<"TAG"` only where the `<<` starts an expression). Measured on a real machine,
//    ruby `x = <<~P` holding /etc/passwd and then File.read(x), the `<<-P` spelling and the
//    interpolated `#{File.read("/etc/passwd")}` all read the file while the guard wrote a bare allow
//    — the text starts on the next line, so no quote was ever seen. The body is judged as the literal
//    it is and the code inside `#{...}` is scanned as program text; `a <<b` / `a <<"x"` stay the
//    append operator (measured to give [1] / ["x"]). `print <<EOF` (perl) and `puts <<P` (ruby) without
//    ~ or - are heredocs too: the terminator line settles it (measured: printed the file).
//  - A command the interpreter itself runs from that program text is judged as a command line: measured
//    on a real machine, `perl -e 'print qx{head -1 /etc/passwd}'`, perl backticks,
//    `ruby -e 'puts %x(head -1 /etc/passwd)'` and ruby backticks all printed the file while the guard
//    wrote a bare allow. perl's qx{...} / backticks and ruby's %x(...) / backticks are read and handed
//    to the same command judgement as `sh -c`; so is a named call — perl `readpipe(...)` / `system(...)`,
//    ruby `system(...)` / `exec(...)` / `IO.popen(...)` / `spawn(...)` — when its first argument is a
//    single quoted string (measured: all printed the file; the list form does not use a shell and its
//    path is already judged as a literal). ruby's Open3 module is the same shape under its own names:
//    `Open3.capture2("head -1 /etc/passwd")`, `capture2e`, `capture3`, `popen2e` and the `pipeline`
//    family also printed the file while the guard wrote a bare allow (ruby 2.6.10), so every
//    Open3.singleton_methods name is listed. Quoted strings are skipped, so text that merely spells qx is
//    not a command. perl's `open()` is the same two ways: a pipe argument (`open(F, "cmd |")`,
//    `open(F, "| cmd")`, `open(my $fh, "-|", "cmd")`, `open(my $fh, "|-", "cmd")`, with or without
//    parentheses) is a command line (measured: printed the file), and a mode-prefixed argument
//    (`open(F, "< path")`, `"> path"`, `">> path"`, `"+< path"`) is the location behind the prefix
//    (measured: printed / wrote the file). ruby's `open("|cmd")` is read the same way.
//  - awk's program is the first operand that is not an option — it never sits behind a flag — so it
//    is taken by operand position, not by spelling. Measured on a real machine (awk version 20200816)
//    before this, the program text was never read: `awk 'BEGIN{system("head -1 /etc/passwd")}'`,
//    `awk 'BEGIN{"head -1 /etc/passwd" | getline x; print x}'`, `awk 'BEGIN{getline l <
//    "/etc/passwd"}'` and `awk 'BEGIN{print "x" > "/tmp/…"}'` printed or wrote the file while the
//    guard wrote a bare allow. Its strings are literals (a path is judged as one); a string handed to
//    `system("…")` or sitting next to a single `|` (`"cmd" | getline`, `print … | "cmd"`) is a
//    command line and goes to the same judgement as `sh -c`. `-F fs`, `-v var=val`, `-f file` and
//    gawk's `-e` / `--source` / `-l` / `-i` take an argument and are skipped as such.
//    A string expression is every string written side by side, joined the way awk joins them (no
//    operator), with the parentheses around it read as the same expression: measured on a real
//    machine, `system("he" "ad -1 /etc/passwd")`, `"head -1 /etc/" "passwd" | getline`,
//    `print "x" | ("head -1 /etc/passwd")` and `print "x" | "head -1 " "/etc/passwd"` printed the
//    file while the guard wrote a bare allow — only the first string was read as the command and a
//    piece that is not a whole path is not a path. Named residual: a string expression with a
//    variable between two strings, and the run-time link that gives that variable its text.
//  - python runs a command from its program text through a call, never a builtin: `os.system(…)` and
//    `os.popen(…)` hand their string to the shell, `subprocess.run` / `call` / `check_call` /
//    `check_output` / `Popen` do when `shell=True` (`subprocess.getoutput` / `getstatusoutput` always
//    do), `asyncio.create_subprocess_shell(…)` always does. Measured on a real machine (python 3.9.6)
//    before this, `python3 -c 'import os; os.system("head -1 /etc/passwd")'`, the `os.popen` spelling,
//    `subprocess.run` / `check_output` with `shell=True`, `getoutput`, `Popen` and `call`, the asyncio
//    call and `from os import system; system(…)` all printed the file while the guard wrote a bare
//    allow — the string was read as a location only, and a command line with arguments in it does not
//    spell one. The command string is judged as a command line (the same as `sh -c`); python joins
//    literals written side by side before the call sees them, so that join is read too
//    (`os.popen("head -1 /etc/" "passwd")` printed the file). A program-name list whose first item is
//    a shell and which names `-c` next to a string is read as its command
//    (`subprocess.run(["sh","-c","head -1 /etc/passwd"])`, measured: printed the file). A string
//    without `shell=True` runs nothing (measured: `subprocess.run("head -1 /etc/passwd")` raises
//    FileNotFoundError), so it is left alone. Only `os` / `subprocess` / `asyncio` names are taken,
//    bare only when the program imports them (`from os import system`, `import subprocess as sp`), so
//    a `run(…)` of some other framework is not taken for the subprocess one. A name the program
//    binds once to a plain string (or to the literal `True`) is read where a call is handed it:
//    measured, `python3 -c 'import os; cmd="head -1 /etc/passwd"; os.system(cmd)'` printed the file,
//    as did `subprocess.run(cmd, shell=True)`, `subprocess.run(["sh","-c",cmd])` and
//    `flag=True; subprocess.run("head -1 /etc/passwd", shell=flag)`. Named residuals: a command
//    built at run time (a name assigned twice or from an expression, an f-string with an
//    interpolation, a `**kwargs` dict, a name bound to another name), and a `shell` flag that is
//    neither the literal `True` nor a name bound to it.
//  - A program an interpreter reads from standard input is read too: a shell heredoc (`python3 -
//    <<'EOF'`, `node <<'EOF'`, `sh <<'EOF'`), a here-string (the three-less-than operator and the
//    word after it: `python3 <<< '…'`, `bash <<< 'head -1 /etc/passwd'`, measured on a real machine
//    before this every such form printed the first line of /etc/passwd while the guard wrote a
//    bare allow) and a program written in one stage and piped in (`cat <<'EOF' | python3`, across
//    any number of pass-through stages, e.g. `| tee f | python3`) all count, a command prefix in
//    front of the interpreter (`time`, `env`, `nohup`, `command`, `exec`, `nice`, with or without
//    their valued flags) is looked through, an `env -S '…'` split string value is spread back into
//    words, and a redirection ahead of the command (`2>/dev/null python3 - <<'EOF'`,
//    `cat <<'EOF' | 2>&1 python3`) is skipped. Measured on a real machine (python 3.9.6 / node
//    22.22.3) before this, every one of those forms printed the first line of /etc/passwd while the
//    guard wrote a bare allow. Named residuals: a heredoc or a here-string handed to an interpreter
//    that also carries a script operand (stdin data, not program text), a pipe broken across lines,
//    process substitution, and a here-string word whose program is the output of a command
//    substitution (`bash <<< "$(echo 'head -1 /etc/passwd')"`, read as written). A command
//    substitution in the word that is itself the program (`bash <<< "$(head -1 /etc/passwd)"`) is
//    judged as another command line — measured, denied. A variable in the word is taken from a
//    literal assignment on the same command line, as the assignment bullet above says.
//  - Text printed on one side of a pipe and handed to a reader on the other is that reader's
//    program: `printf '%s\n' 'head -1 /etc/passwd' | bash` runs the printed line. Measured on a
//    real machine (bash 3.2.57 / python 3.9.6) before this rule, the printf `%s` and `%b` forms,
//    a format that itself contains the newline, the echo word list, `sh` / `/bin/bash` / `-s` /
//    `-`, a reused format with two words, `tee` / `cat` / `grep` relays in between, a python body
//    read by `python3`, a literal assignment quoted into the format, an exported variable, the
//    no-newline printf and the subshell group reader (`| ( bash )`) all printed the first line of
//    /etc/passwd while the guard wrote a bare allow. A pipe is read as the whole group (split off
//    at `;`, newline, `&&`, `||`, `&`), a reader is the same test as everywhere else (a shell by
//    its command name, an interpreter by its program text), and the printed text is the literal a
//    printing stage writes (echo / printf, decoded by the format; see printfPrintedText) or a
//    one-shot interpreter program prints itself (`python3 -c 'print("head -1 /etc/passwd")' | bash`,
//    `node -e 'console.log(…)' | bash`, `ruby -e 'puts …' | bash`, `perl -e 'print …' | bash`,
//    `python3 -c 'import sys; sys.stdout.write(…)' | bash`; measured, each printed the first line
//    while the guard wrote a bare allow; see interpreterPrintedText). A literal assignment written
//    on the same command line is expanded into a one-shot program the way the shell does it
//    (unquoted and double-quoted `$X` / braced form; single quotes leave it literal): measured,
//    `X='head -1 /etc/passwd'; python3 -c "print('$X')" | bash` printed the first line while the
//    guard read the program as written (`print('$X')`) and wrote a bare allow; see
//    literalReferenceAt. A stage that only relays its
//    stdin is looked through and the walk continues to the earlier stage that prints: a relay word
//    (tee / cat / grep / sed / head / tail / tr / cut / sort / uniq), or a one-shot interpreter
//    program that copies stdin to stdout (measured, each printed the first line of /etc/passwd
//    through `| bash` while the guard wrote a bare allow: python `sys.stdout.write(sys.stdin.read())`
//    and `print(…, end="")`, node `process.stdin.pipe(process.stdout)`, ruby `puts` / `print
//    $stdin.read` and `$stdout.write($stdin.read)`, perl `-pe ''` and `-ne 'print'`; see
//    interpreterPassthroughStage). Named residuals: a print this guard cannot decode (a format with
//    `%d` or `%5s`, an escape it does not know, an argument that is an unresolved reference, a
//    language print whose argument is a variable or a call, a node template literal, a print to
//    stderr), a relay stage that rewrites the text (upper / concatenation / `perl -pe 's/x/y/'`),
//    a body that comes from a file or a command (curl, `cat f | bash`) rather than being written
//    in the command line, and a variable whose right side is not a plain literal (`X="a$Y"`,
//    `X=$(…)`); `export -n` keeps the shell value, while `unset X` on the same command line drops
//    the literal from all three tables (`unset -f X` only drops a function, so the variable stays).
//  - Every refusal names the path and points at the project's own folder, so the agent can correct
//    itself in the same turn instead of retrying blindly.
//
// The decision log beside the script is the evidence surface: each call that parsed to a path is
// appended as one JSON line, so "the guard refused it" is checkable after a real turn.
const HOOK_SUBDIR = 'hooks'
const GUARD_FILENAME = 'path-guard.cjs'
const ROOTS_FILENAME = 'path-guard-roots.json'
const DECISIONS_FILENAME = 'path-guard-decisions.jsonl'

// The filename is the module-owned marker: provisioning prunes any persisted PreToolUse entry that
// references it, then re-adds the current one, so the hook stays declarative across upgrades while
// third-party hooks in the same file are never touched.
const GUARD_MARKER = GUARD_FILENAME

// Tools whose inputs name a path or a search root. Bash is included because it is the tool that walked
// out of scope in the first place.
const GUARDED_TOOL_MATCHER = 'Read|Edit|MultiEdit|Write|NotebookEdit|Glob|Grep|Bash'

export const pathGuardScriptPath = (configDir: string): string =>
  join(configDir, HOOK_SUBDIR, GUARD_FILENAME)

export const pathGuardRootsPath = (configDir: string): string =>
  join(configDir, HOOK_SUBDIR, ROOTS_FILENAME)

export const pathGuardDecisionsPath = (configDir: string): string =>
  join(configDir, HOOK_SUBDIR, DECISIONS_FILENAME)

// The script itself. Written from source rather than shipped as an asset so the settings entry and the
// code it invokes can never drift apart, and so a packaged app needs no extra resource path.
export const pathGuardScript = (configDir: string): string => {
  const rootsPath = pathGuardRootsPath(configDir)
  const decisionsPath = pathGuardDecisionsPath(configDir)
  const primaryHint = 'the folder your project files live in (the Files panel lists them)'
  return `// App-owned PreToolUse path guard (generated; edit the TypeScript source).
// Refuses a tool call whose path resolves outside this app's own folders. Allows anything it cannot
// read as a path, and allows paths under prefixes a command needs to run at all.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOTS_FILE = ${JSON.stringify(rootsPath)}
const DECISIONS_FILE = ${JSON.stringify(decisionsPath)}
// Directories running a tool needs: interpreters, libraries, devices, TLS material. Deliberately narrow
// — a credential read such as /etc/passwd is still refused, and the system temp dir is NOT here (it holds
// other processes' scratch files; a command that needs it works without spelling an absolute path).
// macOS resolves /etc and /var to /private/…, so both spellings are listed. Windows system directories are
// read from the environment: their drive letter is whatever the machine happens to use.
const SYSTEM_PREFIXES = [
  '/usr', '/bin', '/sbin', '/opt', '/dev', '/System', '/Library', '/Applications',
  '/etc/ssl', '/private/etc/ssl', '/etc/hosts', '/private/etc/hosts',
  process.env.SystemRoot, process.env.windir, process.env.ProgramFiles,
  process.env['ProgramFiles(x86)'], process.env.ProgramData
].filter((prefix) => typeof prefix === 'string' && prefix.trim())

// Downloaded model weights, not project data: the frameworks the app's own notebook runtime ships
// (torch, transformers) fetch their weights into these namespaces and load them back from there, and
// the weights carry no user project content and no credentials. Measured on a real machine: a running
// ESM2/ProteinMPNN job had its cache path refused, while the same bytes stayed reachable from any
// script that computes the path — this hook only judges paths a tool input spells out, so the refusal
// cost real work and protected nothing. Each entry below is a literal namespace, never a wildcard over
// ~/.cache; the Windows spellings are deliberately absent because no reading on that platform says
// where those frameworks put them, and a guess would be a fence that looks wider than it is.
const RUNTIME_CACHE_PREFIXES = [
  path.join(os.homedir(), '.cache', 'torch', 'hub', 'checkpoints'),
  path.join(os.homedir(), '.cache', 'huggingface')
].filter((prefix) => prefix.trim())

const record = (entry) => {
  try {
    fs.mkdirSync(path.dirname(DECISIONS_FILE), { recursive: true })
    fs.appendFileSync(DECISIONS_FILE, JSON.stringify(entry) + '\\n')
  } catch {
    // Recording is evidence, never a gate.
  }
}

const readRoots = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(ROOTS_FILE, 'utf8'))
    const roots = Array.isArray(parsed && parsed.roots) ? parsed.roots : []
    const resolved = roots.filter((r) => r && typeof r === 'string' && r.trim()).map((r) => path.resolve(r))
    // The roots file is the whole authority: no implicit extra root is added here. The system temp dir
    // deliberately is NOT one of them — a command that needs it works without naming an absolute path
    // (and the guard only judges paths a tool input actually spells out), while allowing it would open
    // every other process's scratch files.
    // 「roots」是**真正强制**的那一份（realpath 之后：Windows 上短名 RUNNER~1 会展开成长名，macOS 通常不变）；
    // 「displayed」是**配置里写的那个写法**。拒答要把两者都给出来，否则读者会以为自己配错了地方。
    return {
      roots: resolved.map(realPath),
      displayed: resolved,
      hint: typeof parsed.hint === 'string' ? parsed.hint : ''
    }
  } catch {
    // No readable roots file: allow (see the module comment). Not being able to load the fence must
    // never break a turn.
    return null
  }
}

// A directory can be spelled two ways — macOS symlinks /tmp to /private/tmp, and a relocated install
// may be reached through a link — so comparing resolved strings alone refused legitimate writes to the
// project while accepting the other spelling. Resolve both sides: the roots, and the target by walking
// up to its deepest existing ancestor (a write target need not exist yet), so a symlink can neither
// hide an outside path nor make an inside path look foreign.
const realPath = (value) => {
  let current = value
  const suffix = []
  for (let i = 0; i < 40; i += 1) {
    try {
      const real = fs.realpathSync.native(current)
      return suffix.length ? path.join(real, ...suffix) : real
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return value
      suffix.unshift(path.basename(current))
      current = parent
    }
  }
  return value
}

// Windows paths are case-insensitive and separated by a backslash, POSIX ones by a slash: compare
// folded, separator-normalized paths so the same directory is judged the same however it is spelled.
const IS_WINDOWS = process.platform === 'win32'
const fold = (value) => (IS_WINDOWS ? value.toLowerCase() : value)
const stripTrailingSeparators = (value) => {
  let end = value.length
  while (end > 0 && (value.charAt(end - 1) === '/' || value.charCodeAt(end - 1) === 92)) end -= 1
  return value.slice(0, end)
}
const normalize = (value) => fold(stripTrailingSeparators(String(value)))

const inside = (target, roots) =>
  roots.some(
    (root) => normalize(target) === normalize(root) || normalize(target).startsWith(normalize(root) + path.sep)
  )

const underSystemPrefix = (target) =>
  SYSTEM_PREFIXES.some(
    (prefix) => normalize(target) === normalize(prefix) || normalize(target).startsWith(normalize(prefix) + path.sep)
  )

const underRuntimeCache = (target) =>
  RUNTIME_CACHE_PREFIXES.some(
    (prefix) => normalize(target) === normalize(prefix) || normalize(target).startsWith(normalize(prefix) + path.sep)
  )

// A path a tool input spells out: a POSIX absolute path, a home-relative or parent-escaping one, a
// Windows drive path, or a UNC share. On Windows a drive path that is not recognized here would never be
// judged at all, which would leave the fence open. The backslash is built from its character code on
// purpose: this script is generated from a template literal one level up, where a written backslash goes
// through escape processing a second time and silently changes what the expression matches.
const BACKSLASH = String.fromCharCode(92)
const isDrivePath = (value) =>
  /^[A-Za-z]$/.test(value.charAt(0)) &&
  value.charAt(1) === ':' &&
  (value.length === 2 || value.charAt(2) === '/' || value.charAt(2) === BACKSLASH)
const isUncPath = (value) =>
  value.startsWith(BACKSLASH + BACKSLASH) && value.indexOf(BACKSLASH, 2) > 2
const looksLikePath = (value) =>
  value.startsWith('/') ||
  value.startsWith('./') ||
  value.startsWith('../') ||
  value.startsWith('~') ||
  isDrivePath(value) ||
  isUncPath(value)

// A relative path can walk up inside its own spelling. sub/../../outside/secret.txt is the same
// folder the shell opens as ../outside/secret.txt, but it neither starts with /, ~ nor ../, so the
// prefix test above never saw it. Measured on a real machine: the guard wrote down a bare
// { tool: 'Bash', decision: 'allow' } for cat sub/../../outside/secret.txt (and for the escaped
// spelling sub/..\\../outside/secret.txt) while the shell, started in the roots, read a sibling of
// the roots. Any word whose own segments include .. is now judged, so the folder it lands in decides.
// The separator is compared by character code: in the template literal one level up a written
// backslash goes through escape processing a second time. A POSIX run only treats / as one (a
// backslash there is a filename character — the shell already removed its own escapes when the word
// was decoded); a Windows run also takes the Windows separator.
const hasParentSegment = (value) => {
  const separators = IS_WINDOWS ? [47, 92] : [47]
  let start = 0
  for (let i = 0; i <= value.length; i += 1) {
    if (i === value.length || separators.includes(value.charCodeAt(i))) {
      if (value.slice(start, i) === '..') return true
      start = i + 1
    }
  }
  return false
}

// A shell word is not the text the tool input spells: the shell removes quotes, honours backslash
// escapes and decodes $'...' before the path is used. Measured on a real machine, cat $'/etc/passwd',
// cat $'/etc'/passwd, cat $"/etc/passwd", cat ./..\\/outside/secret.txt and cat ./..''/outside/secret.txt
// were all allowed (the log kept only a bare allow, with no path in it) while the shell read /etc/passwd
// or the sibling of the roots. None of those spellings needs the environment, so they are decoded here
// rather than left open: the same word the shell builds is the word judged. A shell variable or a
// command substitution is a different matter (its value lives in the shell, not in the hook) and stays
// the named residual in the module comment: it is carried through as literal text, exactly as before.
const decodeAnsiC = (body) => {
  let out = ''
  let i = 0
  while (i < body.length) {
    if (body.charCodeAt(i) !== 92) {
      out += body.charAt(i)
      i += 1
      continue
    }
    if (i + 1 >= body.length) {
      out += body.charAt(i)
      i += 1
      continue
    }
    const ch = body.charAt(i + 1)
    const code = body.charCodeAt(i + 1)
    const simple = { a: 7, b: 8, e: 27, E: 27, f: 12, n: 10, r: 13, t: 9, v: 11 }[ch]
    if (typeof simple === 'number') {
      out += String.fromCharCode(simple)
      i += 2
      continue
    }
    if (ch === '?' || ch === "'" || ch === '"' || ch === BACKSLASH) {
      out += ch
      i += 2
      continue
    }
    if (code >= 48 && code <= 55) {
      let j = i + 1
      let digits = ''
      while (
        j < body.length &&
        digits.length < 3 &&
        body.charCodeAt(j) >= 48 &&
        body.charCodeAt(j) <= 55
      ) {
        digits += body.charAt(j)
        j += 1
      }
      out += String.fromCharCode(parseInt(digits, 8) & 0xff)
      i = j
      continue
    }
    if (ch === 'x' || ch === 'u' || ch === 'U') {
      const max = ch === 'x' ? 2 : ch === 'u' ? 4 : 8
      let j = i + 2
      let hex = ''
      while (j < body.length && hex.length < max) {
        const c = body.charCodeAt(j)
        const digit = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1
        if (digit < 0) break
        hex += body.charAt(j)
        j += 1
      }
      if (hex.length > 0) {
        const point = parseInt(hex, 16)
        out += ch === 'x' ? String.fromCharCode(point) : String.fromCodePoint(Math.min(point, 0x10ffff))
        i = j
        continue
      }
      out += BACKSLASH + ch
      i += 2
      continue
    }
    if (ch === 'c' && i + 2 < body.length) {
      out += String.fromCharCode(body.charCodeAt(i + 2) & 31)
      i += 3
      continue
    }
    out += BACKSLASH + ch
    i += 2
  }
  return out
}

// 同一条命令行里写下的字面量赋值（见 literalAssignments）在 shell 展开的那两层按值代入：未加引号
// 与双引号里的 $X / 花括号写法是它的值，单引号里原样是文字；被反斜杠转义的美元符也不展开。真机（macOS
// bash 3.2.57 / python 3.9.6）：X='head -1 /etc/passwd'; python3 -c "print('$X')" | bash 打印
// /etc/passwd 首行，而守卫把程序按写下的样子读成 print('$X') ⇒ 裸 allow。名字后面还得不是名字字符
// （$Xy 不是 X）；表里没有的名字原样留着。表里只有右边的字面量（不含 $、反引号），代入不会造程序。
const literalReferenceAt = (text, from, variables) => {
  if (!variables || text.charAt(from) !== '$') return null
  let start = from + 1
  let braced = false
  if (text.charAt(start) === '{') {
    braced = true
    start += 1
  }
  let end = start
  while (end < text.length) {
    const code = text.charCodeAt(end)
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
    const digit = code >= 48 && code <= 57
    if (!letter && !(digit && end > start)) break
    end += 1
  }
  if (end === start) return null
  if (braced) {
    if (text.charAt(end) !== '}') return null
    end += 1
  }
  const name = text.slice(start, braced ? end - 1 : end)
  if (!variables.has(name)) return null
  return { value: variables.get(name), next: end }
}
const decodeShellWord = (raw, variables) => {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const code = raw.charCodeAt(i)
    if (code === 92) {
      if (i + 1 >= raw.length) {
        out += raw.charAt(i)
        i += 1
        continue
      }
      out += raw.charAt(i + 1)
      i += 2
      continue
    }
    if (code === 39) {
      const end = raw.indexOf("'", i + 1)
      if (end < 0) return { partial: out + raw.slice(i + 1) }
      out += raw.slice(i + 1, end)
      i = end + 1
      continue
    }
    if (code === 34) {
      let j = i + 1
      let closed = false
      while (j < raw.length) {
        const c = raw.charCodeAt(j)
        if (c === 92 && j + 1 < raw.length) {
          const nextCode = raw.charCodeAt(j + 1)
          if (nextCode === 34 || nextCode === 92 || nextCode === 36 || nextCode === 96) {
            out += raw.charAt(j + 1)
            j += 2
            continue
          }
          out += raw.charAt(j) + raw.charAt(j + 1)
          j += 2
          continue
        }
        if (c === 36) {
          const reference = literalReferenceAt(raw, j, variables)
          if (reference !== null) {
            out += reference.value
            j = reference.next
            continue
          }
        }
        if (c === 34) {
          closed = true
          j += 1
          break
        }
        out += raw.charAt(j)
        j += 1
      }
      if (!closed) return { partial: out }
      i = j
      continue
    }
    if (code === 36 && raw.charCodeAt(i + 1) === 39) {
      let j = i + 2
      let body = ''
      let closed = false
      while (j < raw.length) {
        const c = raw.charCodeAt(j)
        if (c === 92 && j + 1 < raw.length) {
          body += raw.charAt(j) + raw.charAt(j + 1)
          j += 2
          continue
        }
        if (c === 39) {
          closed = true
          j += 1
          break
        }
        body += raw.charAt(j)
        j += 1
      }
      if (!closed) return { partial: out + decodeAnsiC(body) }
      out += decodeAnsiC(body)
      i = j
      continue
    }
    if (code === 36 && raw.charCodeAt(i + 1) === 34) {
      // The translated double-quoted string: same content, same quoting rules as "...".
      i += 1
      continue
    }
    if (code === 36) {
      const reference = literalReferenceAt(raw, i, variables)
      if (reference !== null) {
        out += reference.value
        i = reference.next
        continue
      }
    }
    out += raw.charAt(i)
    i += 1
  }
  return { value: out }
}

// Absolute, home-relative and parent-escaping tokens written anywhere in a shell command. Quoting,
// KEY=value prefixes and the shell's own separators are stripped; a bare filename or a flag is not a
// path and stays out. The separators matter: measured on a real machine, a command that changed into
// the install's own root and then listed it was refused because the semicolon travelled inside the
// token, so the decision was recorded against a path one character off the root itself.
//
// A word is split the way the shell splits it: whitespace and shell punctuation end a word only when
// they sit outside a quote, so "echo 'see /etc/passwd'" is one word that names nothing to open —
// measured before this, the space inside the quote tore it into /etc/passwd' and the command was
// refused — while "cat '/etc/pa ssword'" is one word that does name a location. An unclosed quote is
// still refused by name when what it already spelled is a path (bash rejects the command as a syntax
// error anyway, so nothing runs), and a non-path word with an open quote is left alone.
//
// A command the shell is asked to run *as a command* is judged again by the same rules, because its
// argument is another command line: "bash -c 'cat /etc/passwd'", "sh -c "…"", "bash -lc …", nested
// wrappers, and "eval …". Measured before this, those three were refused only because the quote split
// the word and the leftover half was an unclosed quote starting with a slash — so a quote-aware
// splitter alone would have allowed them. Which names count as a wrapper is deliberately a short list
// of POSIX shells (sh/bash/zsh/dash/ksh/fish, a single-dash flag carrying c) plus eval; "sudo" and
// "ssh host cmd" are named residuals, not guessed at. "xargs" and "find -exec" need no rule here:
// the words after them are judged like any other word, and only a placeholder they fill at run
// time stays open. Command substitutions are judged where the word is scanned (commandSubstitutions).
//
// An interpreter's program text ("python -c", "node -e", "perl -e", "ruby -e") is not a command line,
// but the string literals in it are what the program opens, so those literals are judged as paths:
// "python3 -c "open('/etc/passwd')"" and "node -e "require('fs').readFileSync('/etc/passwd')"".
const UNTERMINATED_QUOTE_REFUSAL =
  'a quote the shell never closes hides the rest of the path — close the quote, or spell the absolute path'
const WORD_SPACE_CODES = [32, 9, 10, 13]
const WORD_PUNCTUATION_CODES = [59, 124, 38, 40, 41, 60, 62]
const WORD_BREAK_CODES = WORD_SPACE_CODES.concat(WORD_PUNCTUATION_CODES)
const SHELL_WRAPPER_NAMES = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']
const INTERPRETER_PROGRAM_FLAGS = {
  python: 'c',
  python3: 'c',
  perl: 'eE',
  ruby: 'e',
  node: 'ep',
  bun: 'ep',
  osascript: 'e'
}
// 程序文本可以贴在旗标后面写成同一个词（python3 -c"…"、perl -e'…'、ruby -e'…'），也可以夹在选项簇里
// （python3 -uc"…"、perl -ne'…'）；node 连程序文本用长写法（--eval / --print，等号或下一个词）给。
// 真机上量过：拆开写的 -c / -e 会被判，换这几种拼法就落到裸 allow，而解释器真的把那段程序跑了。
const INTERPRETER_GLUED_PROGRAM = ['python', 'python3', 'perl', 'ruby', 'bun', 'osascript']
const INTERPRETER_LONG_PROGRAM_OPTIONS = { node: ['eval', 'print'], bun: ['eval', 'print'] }
// bun 的程序文本按 node 那一套读（引号串、模板字面量、花括号插值里的代码）：同一个运行时语言。
// osascript 缺省是 AppleScript；-l JavaScript 时由 osascriptLanguage 换成 jxa（见 osascript 那一段）。
const INTERPRETER_LANGUAGE_ALIASES = { bun: 'node', python3: 'python', osascript: 'applescript' }
const MAX_WRAPPER_DEPTH = 3
// 一条命令前面还能再挂一个命令前缀，前缀不改变后面跑的是谁。真机上（python 3.9.6 / node 22.22.3，
// macOS arm64）量过：time python3 - <<'EOF'、env python3 - <<'EOF'、nohup python3 -、command python3 -、
// exec python3 -、env FOO=1 python3 -、env -i python3 -、/usr/bin/time -p python3 -、time -p python3 -、
// time node <<'EOF' 每一条都打印了 /etc/passwd 首行，而守卫读命令只看命令段的第 0 个词，于是认不出
// 那个解释器、heredoc 体一个字没读（裸 allow）。名单和 shell 包装一样是短名单；带值的前缀旗标
// （env -u/-C/-S、time -f/-o、exec -a）后面那个词是旗标的值不是命令名，连着值一起吃；两个横线的
// 终止符收尾。nice 同一族（真机 nice python3 - <<'EOF'、nice -n 5 python3 -、nice -5 python3 -
// 与 cat <<'EOF' | nice -n 5 python3 都打印 /etc/passwd 首行），带值的旗标只有 -n。
const COMMAND_PREFIX_WORDS = {
  time: ['-f', '-o', '--format', '--output'],
  env: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'],
  nohup: [],
  command: [],
  exec: ['-a'],
  nice: ['-n']
}
// 跳开 argv 前面的赋值词与命令前缀，返回真正那条命令在 argv 里的下标（没有命令词就返回 argv.length）。
const commandWordIndex = (argv) => {
  let i = 0
  for (;;) {
    while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) i += 1
    if (i >= argv.length) return i
    const name = lastSegmentOf(argv[i])
    if (!Object.prototype.hasOwnProperty.call(COMMAND_PREFIX_WORDS, name)) return i
    const valued = COMMAND_PREFIX_WORDS[name]
    i += 1
    while (i < argv.length) {
      const word = argv[i]
      if (word === '--') {
        i += 1
        break
      }
      if (word.length < 2 || word.charAt(0) !== '-') break
      i += 1
      if (valued.indexOf(word) >= 0 && i < argv.length) i += 1
    }
  }
}
// 重定向不是命令词也不是操作数，但它会把「谁吃标准输入」那一段切坏：真机上 2>/dev/null python3 -
// <<'EOF'、2>&1 python3 - <<'EOF'、cat <<'EOF' | 2>&1 python3、cat <<'EOF' | 3<&0 python3 都打印
// /etc/passwd 首行，而守卫的 shell 词表在第一个标点处就断了（命令段那个数字词被当成命令名，管道段
// 那个数字词被当成命令词）⇒ 裸 allow。这段文本专门用来找「吃标准输入的命令」，把非 heredoc 的
// 重定向算子连同它的目标词删掉（<< 留给 shellHeredocs，<(…) 进程替换由 processSubstitutionParts 单独看）；
// 全命令那一股照旧逐词判路径，所以被删掉的目标文件名没有漏判。
const withoutRedirections = (text) => {
  const source = String(text)
  let out = ''
  let quote = ''
  let i = 0
  const isSpace = (code) => code === 32 || code === 9 || code === 13 || code === 10
  const skipTarget = (from) => {
    let j = from
    while (j < source.length && isSpace(source.charCodeAt(j))) j += 1
    if (source.charAt(j) === '&') {
      j += 1
      while (j < source.length) {
        const code = source.charCodeAt(j)
        if (code < 48 || code > 57) break
        j += 1
      }
      if (source.charAt(j) === '-') j += 1
      return j
    }
    while (j < source.length) {
      const c = source.charCodeAt(j)
      if (c === 39) {
        const end = source.indexOf("'", j + 1)
        return end < 0 ? source.length : end + 1
      }
      if (c === 34) {
        j += 1
        while (j < source.length) {
          const d = source.charCodeAt(j)
          if (d === 92) {
            j += 2
            continue
          }
          j += 1
          if (d === 34) break
        }
        continue
      }
      if (c === 92) {
        j += 2
        continue
      }
      if (isSpace(c) || ';|&()<>'.indexOf(source.charAt(j)) >= 0) break
      j += 1
    }
    return j
  }
  const dropFdDigits = () => {
    let start = out.length
    while (start > 0) {
      const code = out.charCodeAt(start - 1)
      if (code < 48 || code > 57) break
      start -= 1
    }
    if (start === out.length) return
    if (start > 0) {
      const before = out.charAt(start - 1)
      if (!isSpace(before.charCodeAt(0)) && ';|&()<>'.indexOf(before) < 0) return
    }
    out = out.slice(0, start)
  }
  while (i < source.length) {
    const ch = source.charAt(i)
    const code = source.charCodeAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        out += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (code === 39 && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (code === 34 && quote === 'double') quote = ''
      out += ch
      i += 1
      continue
    }
    if (code === 92) {
      out += source.slice(i, i + 2)
      i += 2
      continue
    }
    if (code === 36 && source.charCodeAt(i + 1) === 39) {
      quote = 'ansi'
      out += "$'"
      i += 2
      continue
    }
    if (code === 39) {
      quote = 'single'
      out += ch
      i += 1
      continue
    }
    if (code === 34) {
      quote = 'double'
      out += ch
      i += 1
      continue
    }
    if (code === 60 && source.charCodeAt(i + 1) === 60) {
      out += '<<'
      i += 2
      if (source.charCodeAt(i) === 45) {
        out += '-'
        i += 1
      }
      continue
    }
    if ((code === 60 || code === 62) && source.charCodeAt(i + 1) !== 40) {
      dropFdDigits()
      let j = i + 1
      if (code === 62 && source.charCodeAt(j) === 62) j += 1
      if (code === 62 && source.charCodeAt(j) === 124) j += 1
      i = skipTarget(j)
      out += ' '
      continue
    }
    out += ch
    i += 1
  }
  return out
}
// 反斜杠加换行是 shell 的行接续：真机上 cat <<'EOF' | \\ 换行 python3、| \\ 换行 grep -v zzz | \\ 换行
// python3、| \\ 换行 node、| tee f \\ 换行 | python3 都打印 /etc/passwd 首行，而守卫把这一对字符
// 原样留在管道段里（shellWords 吃到反斜杠后把换行当成被转义的字符），第一个词成了「换行+python3」
// 一整个词 ⇒ 认不出解释器（裸 allow）。判成读者之前先把这对字符当成空白：引号里只有双引号和
// $'…' 会把反斜杠换行删掉，单引号里它是字面字符，所以单引号内原样留着。
const joinLineContinuations = (text) => {
  const source = String(text)
  let out = ''
  let quote = ''
  let i = 0
  while (i < source.length) {
    const code = source.charCodeAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        if (source.charCodeAt(i + 1) === 10) {
          out += ' '
          i += 2
          continue
        }
        if (source.charCodeAt(i + 1) === 13 && source.charCodeAt(i + 2) === 10) {
          out += ' '
          i += 3
          continue
        }
        out += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (code === 39 && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (code === 34 && quote === 'double') quote = ''
      out += source.charAt(i)
      i += 1
      continue
    }
    if (code === 36 && source.charCodeAt(i + 1) === 39) {
      quote = 'ansi'
      out += "$'"
      i += 2
      continue
    }
    if (code === 39) {
      quote = 'single'
      out += source.charAt(i)
      i += 1
      continue
    }
    if (code === 34) {
      quote = 'double'
      out += source.charAt(i)
      i += 1
      continue
    }
    if (code === 92 && source.charCodeAt(i + 1) === 10) {
      out += ' '
      i += 2
      continue
    }
    if (code === 92 && source.charCodeAt(i + 1) === 13 && source.charCodeAt(i + 2) === 10) {
      out += ' '
      i += 3
      continue
    }
    out += source.charAt(i)
    i += 1
  }
  return out
}
// 管道段外面还能再包一层：真机上 cat <<'EOF' | ( python3 )、| { python3; }、| (python3 -)、
// | ( sh ) 与 ( python3 ) <<'EOF'、{ python3; } <<'EOF'、{ python3 -; } <<'EOF'、{ python3; } <<'EOF'
// 都打印 /etc/passwd 首行，而守卫的词表在第一个标点就断（( / { 是断词符）⇒ 这一段看上去没有命令词
// （裸 allow）。一个段只有整段被一层括号或花括号包住才算包装：里面还是那一条命令（或又一条管道），
// 按同一份正文接着判（stageReaderTargets）。
const wrappedGroup = (text) => {
  const trimmed = String(text).trim()
  if (trimmed.length < 2) return null
  const first = trimmed.charAt(0)
  const last = trimmed.charAt(trimmed.length - 1)
  const pair = first === '(' ? ')' : first === '{' ? '}' : ''
  if (!pair || last !== pair) return null
  let quote = ''
  let depth = 0
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    const ch = trimmed.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 1
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      continue
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (ch === '$' && trimmed.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 1
      continue
    }
    if (ch === "'") {
      quote = 'single'
      continue
    }
    if (ch === '"') {
      quote = 'double'
      continue
    }
    if (ch === '(' || ch === '{') depth += 1
    else if (ch === ')' || ch === '}') {
      depth -= 1
      // 包在第 0 个字符上的那一层在结尾之前就合上了 ⇒ 这一段不止一个词（"( a ) ( b )"），不是包装。
      if (depth === 0 && i < trimmed.length - 1) return null
    }
  }
  if (depth !== 0) return null
  return trimmed.slice(1, -1)
}
// 标记前的那条命令若整条被一层括号 / 花括号包住，把这个组取出来（行首到标记前的那段文本）：
// 只有行尾剩下的全是空白、最后一个顶层组正好收在行尾，才算这一段是组；组前后还夹着别的词
// （cat ( a ) <<EOF 之类）就返回 null，交回原来的段判据。
const trailingGroup = (text) => {
  const source = String(text)
  const stack = []
  let quote = ''
  let span = null
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 1
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      continue
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (ch === '$' && source.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 1
      continue
    }
    if (ch === "'") {
      quote = 'single'
      continue
    }
    if (ch === '"') {
      quote = 'double'
      continue
    }
    if (ch === '(' || ch === '{') {
      stack.push({ ch, at: i })
      continue
    }
    if (ch === ')' || ch === '}') {
      const top = stack[stack.length - 1]
      if (!top || (top.ch === '(' ? ')' : '}') !== ch) continue
      stack.pop()
      if (stack.length === 0) span = { start: top.at, end: i }
    }
  }
  if (!span || stack.length > 0) return null
  if (source.slice(span.end + 1).trim() !== '') return null
  return source.slice(span.start, span.end + 1)
}
// env -S / --split-string 的值是 env 自己再切一遍的句子：真机上 env -S 'python3 -' <<'EOF'、
// env -Spython3 <<'EOF'、env -S 'FOO=1 python3 -' <<'EOF'、env -S 'sh -c "head -1 /etc/passwd"' 与
// env -S 'python3 -c "…"' 都打印 /etc/passwd 首行，而守卫把那一整个值当一个词，解释器、旗标、
// 程序都没回到词表里（裸 allow）。把这个值按空白与引号切开再插回词表（-S 与它的值两个字都不留），
// 后面的判据就不必知道 env 有过这一层。BSD 的 env 只认 -S（本机量到 --split-string 是非法选项），
// GNU 的长写法一起认 —— 多认一个只会更严。只认 env 自己选项区里的 -S：遇到 -- 或非旗标词就收。
const splitStringWords = (value) => {
  const text = String(value)
  const out = []
  let i = 0
  const isSpace = (code) => code === 32 || code === 9 || code === 13 || code === 10
  while (i < text.length) {
    while (i < text.length && isSpace(text.charCodeAt(i))) i += 1
    if (i >= text.length) break
    const start = i
    while (i < text.length) {
      const code = text.charCodeAt(i)
      if (isSpace(code)) break
      if (code === 39) {
        const end = text.indexOf("'", i + 1)
        i = end < 0 ? text.length : end + 1
        continue
      }
      if (code === 34) {
        i += 1
        while (i < text.length) {
          const d = text.charCodeAt(i)
          if (d === 92) {
            i += 2
            continue
          }
          i += 1
          if (d === 34) break
        }
        continue
      }
      if (code === 92) {
        i += 2
        continue
      }
      i += 1
    }
    const raw = text.slice(start, Math.min(i, text.length))
    if (raw) out.push({ raw, unterminated: false })
  }
  return out
}
const expandSplitStrings = (words) => {
  const out = []
  let i = 0
  while (i < words.length) {
    const item = words[i]
    if (item.separator) {
      out.push(item)
      i += 1
      continue
    }
    const word = decodedWord(item)
    if (!word || lastSegmentOf(word.value) !== 'env') {
      out.push(item)
      i += 1
      continue
    }
    out.push(item)
    i += 1
    while (i < words.length && !words[i].separator) {
      const opt = decodedWord(words[i])
      if (!opt || opt.value === undefined) break
      const value = opt.value
      if (value === '--' || value.length < 2 || value.charAt(0) !== '-') break
      if (value === '-u' || value === '-C' || value === '--unset' || value === '--chdir') {
        out.push(words[i])
        i += 1
        if (i < words.length && !words[i].separator) {
          out.push(words[i])
          i += 1
        }
        continue
      }
      if (value === '-S' || value === '--split-string') {
        const next = i + 1 < words.length && !words[i + 1].separator ? decodedWord(words[i + 1]) : null
        if (!next || next.value === undefined) break
        for (const split of splitStringWords(next.value)) out.push(split)
        i += 2
        continue
      }
      if (value.indexOf('--split-string=') === 0) {
        for (const split of splitStringWords(value.slice(15))) out.push(split)
        i += 1
        continue
      }
      if (value.indexOf('-S') === 0) {
        for (const split of splitStringWords(value.slice(2))) out.push(split)
        i += 1
        continue
      }
      out.push(words[i])
      i += 1
    }
  }
  return out
}
const shellWords = (command) => {
  const text = String(command)
  const items = []
  let i = 0
  // 换行在 shellWords 里算空白（不是标点分隔符），但它是两条命令的分界：echo hi 换行 cat /etc/passwd
  // 是两个词、两条命令。只有打印词判定需要这个边界（见 textWordIndices），所以记在词上而不是拆成
  // 分隔符 —— 其余按 separator 截断调用方（argv / -c 程序词 …）的行为一个字节不变。
  let lineStart = false
  while (i < text.length) {
    const first = text.charCodeAt(i)
    if (WORD_SPACE_CODES.indexOf(first) >= 0) {
      if (first === 10) lineStart = true
      i += 1
      continue
    }
    if (WORD_PUNCTUATION_CODES.indexOf(first) >= 0) {
      items.push({ separator: true, sep: text.charAt(i) })
      lineStart = false
      i += 1
      continue
    }
    const start = i
    let unterminated = false
    while (i < text.length) {
      const c = text.charCodeAt(i)
      if (WORD_BREAK_CODES.indexOf(c) >= 0) break
      if (c === 92) {
        i += 2
        continue
      }
      if (c === 36 && text.charCodeAt(i + 1) === 39) {
        i += 2
        while (i < text.length) {
          const d = text.charCodeAt(i)
          if (d === 92) {
            i += 2
            continue
          }
          if (d === 39) break
          i += 1
        }
        if (i >= text.length) {
          unterminated = true
          break
        }
        i += 1
        continue
      }
      if (c === 39 || c === 34) {
        const quote = c
        i += 1
        while (i < text.length) {
          const d = text.charCodeAt(i)
          if (d === 92 && quote === 34) {
            i += 2
            continue
          }
          if (d === quote) break
          i += 1
        }
        if (i >= text.length) {
          unterminated = true
          break
        }
        i += 1
        continue
      }
      i += 1
    }
    items.push({ raw: text.slice(start, Math.min(i, text.length)), unterminated, lineStart, start })
    lineStart = false
  }
  return items
}
// Brace expansion is the shell's own step on a word, before any command runs: an unquoted
// {a,b} becomes two words. Measured on this machine, a printf with a one-per-line format printed
// /etc/passwd and ./x from the word {/etc/passwd,./x}, while the guard read that braced spelling as
// a regular expression (its head test accepts a brace) and wrote a bare allow entry for
// cat {/etc/passwd,./x}, cat {/etc,}/passwd, ls {/etc,/tmp} and cat {..,/tmp}/x — the shell read
// /etc/passwd each time. {sh,bash} -c 'cat /etc/passwd' was allowed for the same reason: the
// wrapper name never stood as its own word, so the wrapper rule never saw it. The word is expanded
// here, before anything is judged, so what is judged is the words the shell will actually run.
// Not expanded: braces inside quotes (the shell keeps them literal), a brace right after a dollar
// sign (parameter expansion), an escaped opening brace, and the {a..z} sequence form. A word whose
// expansion needs more than BRACE_WORD_LIMIT words is only partly expanded — named residual.
const BRACE_WORD_LIMIT = 256
// Index just past a quoted stretch starting at 'from': an opening quote (39 or 34), or the ANSI-C
// $'…' form when 'from' points at the dollar. text.length when the quote never closes.
const quotedEnd = (text, from) => {
  const quote = text.charCodeAt(from)
  const ansi = quote === 36
  const closer = ansi ? 39 : quote
  let i = ansi ? from + 2 : from + 1
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 92 && (quote === 34 || ansi)) {
      i += 2
      continue
    }
    if (c === closer) return i + 1
    i += 1
  }
  return text.length
}
// A word the shell parsing the line hands over as written: nothing but single-quoted stretches
// and ANSI-C $'…' stretches (the shell expands nothing inside either and leaves the text to
// whoever reads it next; the ANSI-C form first decodes its backslash escapes). Measured on a real
// machine (macOS bash 3.2.57): X='head -1 /etc/passwd'; bash -c '$X' and bash -c $'$X' printed
// nothing — the child shell's environment has no X, since the assignment was never exported —
// while bash -c "$X", export X='…'; bash -c '$X', export X='…'; bash -c $'$X',
// export X='…'; bash -c $'\\x24X', export X='…'; bash <<< $'\\x24X' and X='…' bash -c '$X' (a
// prefix assignment is in that command's environment) each printed the first line of
// /etc/passwd. An ANSI-C body carrying a backslash-u or backslash-U escape stays off this rule
// (named residual):
// macOS bash 3.2 leaves the escape literal, bash 4.2+ decodes it to the character it names, so the
// word falls back to the same-line table and is denied rather than read as the child's.
const childShellQuotedWord = (raw) => {
  if (!raw) return false
  let i = 0
  while (i < raw.length) {
    const code = raw.charCodeAt(i)
    const ansi = code === 36 && raw.charCodeAt(i + 1) === 39
    if (code !== 39 && !ansi) return false
    const end = quotedEnd(raw, i)
    if (raw.charCodeAt(end - 1) !== 39) return false
    if (ansi && /\\\\[uU]/.test(raw.slice(i + 2, end - 1))) return false
    i = end
  }
  return i > 0
}
// The group that starts at 'from' (a brace outside quotes): its alternatives when it holds a comma
// at its own depth — outside quotes, outside nested braces and outside a dollar-brace expansion —
// or null when it does not (the shell leaves those braces literal, and a nested group may still
// expand inside them).
const braceGroupAt = (text, from) => {
  let depth = 0
  const commas = []
  let i = from
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 92) {
      i += 2
      continue
    }
    if (c === 39 || c === 34) {
      i = quotedEnd(text, i)
      continue
    }
    if (c === 36 && text.charCodeAt(i + 1) === 39) {
      i = quotedEnd(text, i)
      continue
    }
    if (c === 36 && text.charCodeAt(i + 1) === 123) {
      let inner = 0
      let j = i + 1
      while (j < text.length) {
        const d = text.charCodeAt(j)
        if (d === 123) inner += 1
        else if (d === 125) {
          inner -= 1
          if (inner === 0) {
            j += 1
            break
          }
        }
        j += 1
      }
      i = j
      continue
    }
    if (c === 123) {
      depth += 1
      i += 1
      continue
    }
    if (c === 125) {
      depth -= 1
      if (depth === 0) {
        if (commas.length === 0) return null
        const parts = []
        let prev = from + 1
        for (const at of commas) {
          parts.push(text.slice(prev, at))
          prev = at + 1
        }
        parts.push(text.slice(prev, i))
        return { end: i + 1, parts }
      }
      i += 1
      continue
    }
    if (c === 44 && depth === 1) commas.push(i)
    i += 1
  }
  return null
}
const braceVariants = (raw) => {
  const text = String(raw)
  let left = BRACE_WORD_LIMIT
  let truncated = false
  const expand = (s) => {
    let i = 0
    while (i < s.length) {
      const c = s.charCodeAt(i)
      if (c === 92) {
        i += 2
        continue
      }
      if (c === 39 || c === 34) {
        i = quotedEnd(s, i)
        continue
      }
      if (c === 36 && s.charCodeAt(i + 1) === 39) {
        i = quotedEnd(s, i)
        continue
      }
      if (c === 123 && s.charCodeAt(i - 1) !== 36) {
        const group = braceGroupAt(s, i)
        if (group) {
          const out = []
          for (const part of group.parts) {
            const joined = s.slice(0, i) + part + s.slice(group.end)
            for (const variant of expand(joined)) {
              if (left <= 0) {
                truncated = true
                return out
              }
              left -= 1
              out.push(variant)
            }
          }
          return out
        }
      }
      i += 1
    }
    return [s]
  }
  const variants = expand(text)
  return { variants, truncated }
}
const decodedWord = (item, variables) => {
  if (!item || item.separator || item.raw === undefined) return null
  const decoded = decodeShellWord(item.raw, variables)
  const open = decoded.partial !== undefined
  return { value: open ? decoded.partial : decoded.value, open }
}
const lastSegmentOf = (value) => {
  let at = -1
  for (let i = value.length - 1; i >= 0; i -= 1) {
    const code = value.charCodeAt(i)
    if (code === 47 || code === 92) {
      at = i
      break
    }
  }
  return at >= 0 ? value.slice(at + 1) : value
}
const LITERAL_DELIMITER_PAIRS = { '(': ')', '[': ']', '{': '}', '<': '>' }
const TEMPLATE_QUOTE = String.fromCharCode(96)
const isWordCharacter = (ch) => ch !== '' && /[A-Za-z0-9_]/.test(ch)
const isSpaceCharacter = (ch) => ch !== '' && ch.charCodeAt(0) <= 32
// Reads a literal whose opening delimiter has already been seen: a paired delimiter nests the way the
// language nests it, and a backslash escapes the character after it. next is -1 when the text ends
// inside the literal, which still yields what it read — the same as the plain quote path below.
const readDelimitedLiteral = (text, from, open) => {
  const close = LITERAL_DELIMITER_PAIRS[open] || open
  const paired = close !== open
  let depth = 1
  let body = ''
  let i = from
  while (i < text.length) {
    const ch = text.charAt(i)
    if (ch.charCodeAt(0) === 92 && i + 1 < text.length) {
      body += text.charAt(i + 1)
      i += 2
      continue
    }
    if (paired && ch === open) {
      depth += 1
    } else if (ch === close) {
      depth -= 1
      if (depth === 0) return { body, next: i + 1 }
    }
    body += ch
    i += 1
  }
  return { body, next: -1 }
}
const PERL_QUOTE_OPERATORS = ['qq', 'qw', 'q']
// perl spells a string as q{...} / qq(...) / qw[...] as well as with quotes. The operator is a word of
// its own: a letter before it (seq{) or a sigil ($q{) makes the letter part of another name.
const perlQuoteLiteral = (text, i) => {
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '%') return null
  let op = ''
  for (const candidate of PERL_QUOTE_OPERATORS) {
    if (text.startsWith(candidate, i)) {
      op = candidate
      break
    }
  }
  if (!op) return null
  const open = text.charAt(i + op.length)
  if (!open || isWordCharacter(open) || isSpaceCharacter(open)) return null
  return readDelimitedLiteral(text, i + op.length + 1, open)
}
// perl's regular-expression operators: m// (match), qr// (compile a pattern), s/// (substitute) and
// tr/// / y/// (transliterate). A regular expression is not a location, so the body is skipped — but
// its delimiter need not be a quote character, and a quote inside the pattern is a character of the
// pattern, not the start of a string. Measured on a real machine (perl 5.34.1) before this: perl -e
// 'm{"}; system("head -1 /etc/passwd")', the s{"}{x}, tr{"}{x} and qr{"} spellings, and
// '$_ =~ m{"}g; system(…)' each printed ## (the first line of /etc/passwd) while the guard wrote a
// bare allow — the scan took that quote for the start of a string literal, skipped over the system
// call and never read it. The body is skipped as a pattern; the code perl itself runs out of a pattern
// is read back as program text: (?{ ... }) / (??{ ... }) inside the pattern, and the replacement of
// s/// when its modifiers carry e.
const PERL_REGEX_OPERATORS = ['qr', 'tr', 'm', 's', 'y']
const PERL_REGEX_TWO_PARTS = ['tr', 's', 'y']
const perlRegexLiteral = (text, i) => {
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '%') return null
  let op = ''
  for (const candidate of PERL_REGEX_OPERATORS) {
    if (text.startsWith(candidate, i)) {
      op = candidate
      break
    }
  }
  if (!op) return null
  let j = i + op.length
  const gapStart = j
  while (text.charAt(j) === ' ' || text.charAt(j) === '\\t') j += 1
  const open = text.charAt(j)
  if (!open || isWordCharacter(open) || isSpaceCharacter(open)) return null
  if (j > gapStart && open === '#') return null
  if ('=,)]};'.indexOf(open) >= 0) return null
  const paired = typeof LITERAL_DELIMITER_PAIRS[open] === 'string'
  const first = readDelimitedLiteral(text, j + 1, open)
  if (first.next < 0) return null
  if (PERL_REGEX_TWO_PARTS.indexOf(op) < 0) {
    return { patterns: [first.body], code: null, next: first.next }
  }
  let k = first.next
  if (paired) {
    if (text.charAt(k) !== open) return null
    k += 1
  }
  const second = readDelimitedLiteral(text, k, open)
  if (second.next < 0) return null
  let m = second.next
  let modifiers = ''
  while (m < text.length && isWordCharacter(text.charAt(m))) {
    modifiers += text.charAt(m)
    m += 1
  }
  return {
    patterns: [first.body],
    code: modifiers.indexOf('e') >= 0 ? second.body : null,
    next: m
  }
}
// Code perl runs out of a pattern: (?{ ... }) runs each time the pattern is tried, (??{ ... }) runs
// it and matches what it returns. Both were refused only because the call text sat verbatim in the
// program; skipping the pattern must not lose them, so the code between the braces is read back as
// program text. A quoted literal inside the code is skipped as a whole so a brace in it does not end
// the block early.
const perlPatternCodeBlocks = (body) => {
  const out = []
  let i = 0
  while (i < body.length) {
    const at = body.indexOf('(?', i)
    if (at < 0) break
    let k = at + 2
    if (body.charAt(k) === '?') k += 1
    if (body.charAt(k) !== '{') {
      i = at + 2
      continue
    }
    let depth = 1
    let j = k + 1
    let code = ''
    while (j < body.length && depth > 0) {
      const ch = body.charAt(j)
      if (body.charCodeAt(j) === 92 && j + 1 < body.length) {
        code += ch + body.charAt(j + 1)
        j += 2
        continue
      }
      if (ch === '"' || ch === "'") {
        const literal = readDelimitedLiteral(body, j + 1, ch)
        code += ch + literal.body + ch
        j = literal.next < 0 ? body.length : literal.next
        continue
      }
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) break
      }
      code += ch
      j += 1
    }
    if (depth === 0) out.push(code)
    i = j + 1
  }
  return out
}
const RUBY_PERCENT_KINDS = 'qQwW'
// ruby spells a string as %q(...) / %q{...} and a word list as %w[...]. A percent sign right after a
// word character is the modulo operator, not a literal.
const rubyPercentLiteral = (text, i) => {
  if (text.charAt(i) !== '%') return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev)) return null
  let j = i + 1
  const kind = text.charAt(j)
  if (kind && RUBY_PERCENT_KINDS.indexOf(kind) >= 0) j += 1
  const open = text.charAt(j)
  if (!open || isWordCharacter(open) || isSpaceCharacter(open)) return null
  return readDelimitedLiteral(text, j + 1, open)
}
const LINE_BREAK = String.fromCharCode(10)
const BACKSLASH_CODE = 92
const HEREDOC_TAG = /^[A-Za-z_][A-Za-z0-9_]*$/
const trimTrailingSpace = (line) => {
  let end = line.length
  while (end > 0 && isSpaceCharacter(line.charAt(end - 1))) end -= 1
  return line.slice(0, end)
}
const trimLeadingSpace = (line) => {
  let start = 0
  while (start < line.length && isSpaceCharacter(line.charAt(start))) start += 1
  return line.slice(start)
}
// A heredoc body is a string literal the quote scan cannot see: its text starts on the next line and
// runs to the terminator line. Measured on a real machine (ruby 2.6.10, x = <<~P / a line holding
// /etc/passwd / P, then File.read(x.strip)) the file was read while the guard wrote a bare allow.
// Read for perl and ruby: <<~TAG and <<-TAG always (no operator spells those), and <<TAG /
// <<'TAG' / <<"TAG" only where the << starts an expression — after = ( [ { , ; : ? ! | & + * / <
// or the start of a line. A letter, ) or ] right before it is the append operator: measured on a real
// machine, a <<b gives [1] and a <<"x" gives ["x"], not a heredoc, and reading those as a body
// would swallow the rest of the program. Where the spelling is also the append operator, the
// terminator line settles it: print <<EOF (perl) and puts <<P (ruby) are heredocs — measured on a
// real machine, ruby -e 'puts File.read(<<P.strip)' printed the file — and a heredoc always has a
// line holding its tag, while an append has none, so a form with no terminator line is left alone.
// A single-quoted tag does not interpolate; an unquoted or double-quoted one does, and the code inside
// #{...} is the program again, so it is scanned like the program text it is.
const readHeredoc = (text, i) => {
  if (text.charAt(i) !== '<' || text.charAt(i + 1) !== '<') return null
  if (i > 0 && text.charAt(i - 1) === '<') return null
  let j = i + 2
  let marker = ''
  const shape = text.charAt(j)
  if (shape === '~' || shape === '-') {
    marker = shape
    j += 1
  }
  let tag = ''
  let single = false
  const opener = text.charAt(j)
  if (opener === "'" || opener === '"') {
    let k = j + 1
    while (k < text.length && text.charAt(k) !== opener) k += 1
    if (k >= text.length) return null
    tag = text.slice(j + 1, k)
    j = k + 1
    single = opener === "'"
  } else {
    let k = j
    while (k < text.length && isWordCharacter(text.charAt(k))) k += 1
    tag = text.slice(j, k)
    j = k
  }
  if (!tag || !HEREDOC_TAG.test(tag)) return null
  let ambiguous = false
  if (!marker) {
    let p = i - 1
    while (p >= 0 && isSpaceCharacter(text.charAt(p)) && text.charCodeAt(p) !== 10) p -= 1
    if (p >= 0) {
      const before = text.charAt(p)
      if (isWordCharacter(before)) ambiguous = true
      else if (before === ')' || before === ']' || before === '}' || before === "'" || before === '"')
        ambiguous = true
      else if (before === TEMPLATE_QUOTE) ambiguous = true
    }
  }
  const lineEnd = text.indexOf(LINE_BREAK, j)
  if (lineEnd < 0) return null
  const bodyStart = lineEnd + 1
  let cursor = bodyStart
  while (cursor <= text.length) {
    const nl = text.indexOf(LINE_BREAK, cursor)
    const line = nl < 0 ? text.slice(cursor) : text.slice(cursor, nl)
    let probe = trimTrailingSpace(line)
    if (marker) probe = trimLeadingSpace(probe)
    if (probe === tag) {
      const body = text.slice(bodyStart, cursor)
      const trimmed =
        body.length > 0 && body.charAt(body.length - 1) === LINE_BREAK ? body.slice(0, -1) : body
      return { body: trimmed, next: nl < 0 ? text.length : nl + 1, interpolating: !single }
    }
    if (nl < 0) break
    cursor = nl + 1
  }
  if (ambiguous) return null
  return { body: text.slice(bodyStart), next: text.length, interpolating: !single }
}
// The program inside a ruby interpolation: #{"..."}, #{...}. A backslash escapes the hash, so an
// escaped one is text. The closing brace is found by counting braces; an unterminated one runs to the
// end of the body, which still yields the text it read.
const rubyInterpolation = (body) => {
  const text = String(body)
  const out = []
  let i = 0
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === BACKSLASH_CODE && i + 1 < text.length) {
      i += 2
      continue
    }
    if (text.charAt(i) === '#' && text.charAt(i + 1) === '{') {
      let depth = 1
      let j = i + 2
      while (j < text.length && depth > 0) {
        const d = text.charAt(j)
        if (d === '{') depth += 1
        else if (d === '}') depth -= 1
        j += 1
      }
      out.push(text.slice(i + 2, depth === 0 ? j - 1 : j))
      i = j
      continue
    }
    i += 1
  }
  return out
}
// A command the interpreter runs through a named call instead of a quote form: perl's readpipe(...) /
// system(...), ruby's system(...) / exec(...) / IO.popen(...) / spawn(...), and node's child_process
// entry points exec / execSync / spawn / spawnSync / execFile / execFileSync / fork. Measured on a
// real machine before this (perl 5.34.1, ruby 2.6.10): perl -e 'print readpipe("head -1 /etc/passwd")',
// ruby -e 'puts IO.popen("head -1 /etc/passwd").read' and the matching system(...) calls all printed
// the file while the guard wrote a bare allow — the string was read as a location only, and a command
// line with arguments in it does not spell one. The string handed to the call is a command line, so it
// is judged as one (commandTargets, the same as sh -c). Only a call whose first argument is a single
// quoted string is taken: the list form (system("head", path)) does not use a shell and the path in
// it is already judged as a literal.
// node and bun (same language) were measured after the bun flag fix: node -e 'require(
// "child_process").execSync("head -1 /etc/passwd")', the same behind exec, behind a destructured
// const {execSync}=require("child_process") or a variable, and bun's -e / --eval spellings all
// printed ## while the guard wrote a bare allow — the command string was only a literal, and a
// command line with a space in it does not spell a location. The template-literal spelling
// (execSync('head -1 /etc/passwd') with backticks) is the same and is read too; for node the first
// argument may be a template literal, not just ' or ".
// The list form of those calls can still reach a shell when the program is a shell and the array
// names -c: node -e 'require("child_process").spawnSync("sh", ["-c", "head -1 /etc/passwd"])'
// (measured: printed ##, guard wrote a bare allow). That array is read for the string behind -c and
// judged as a command line too. An array without -c, or a program that is not a shell, is left as
// the literals it is; a command built at run time stays the named residual.
// ruby's Open3 module runs a command line through its own method names: capture2 / capture2e /
// capture3 / pipeline / pipeline_r / pipeline_rw / pipeline_start / pipeline_w / popen2e were not in
// the list (popen2 and popen3 were), so measured on a real machine (ruby 2.6.10) Open3.capture2("head
// -1 /etc/passwd") and the pipeline_* / popen2e spellings printed ## while the guard wrote a bare
// allow. The list now holds every Open3.singleton_methods name; pipeline_w was measured too (it
// spawns the command and hands back its stdin). IO.popen2e does not exist in ruby 2.6 (NoMethodError),
// so the name is listed for the Open3 spelling only.
// perl and ruby also take the argument of these calls without a parenthesis: perl -e 'system "head -1
// /etc/passwd"', the same behind exec / readpipe, ruby -e 'system "head -1 /etc/passwd"', the same
// behind exec / spawn / IO.popen "…". Measured on a real machine (perl 5.34.1, ruby 2.6.10): every
// one of them printed the first line of /etc/passwd while the guard wrote a bare allow — the call was
// only looked for with a parenthesis after the name, and without one the string was read as a
// location alone. The quoted word right after the name is the same argument, so it is judged as a
// command line the same way. A name that merely ends in one of these words (mysystem "…") is still
// not a call.
// Three more spellings were measured on the same machine and printed /etc/passwd while the guard
// wrote a bare allow: perl's package-qualified builtins (CORE::system / CORE::exec / CORE::readpipe
// — the scope before the "::" is what names them, so only that scope is let through; CORE::GLOBAL::
// system is an Undefined subroutine and main::system is not a command), ruby's Kernel::system /
// Kernel::exec (a "::" call is real there too), and perl's IPC::Open3 / IPC::Open2 open3(my $in, my
// $out, my $err, "cmd …") / open2(my $out, my $in, "cmd …") — the leading arguments are handle
// declarations, not strings, so the call only shows itself once those are behind it.
const INTERPRETER_COMMAND_CALLS = {
  node: [
    'exec',
    'execFile',
    'execFileSync',
    'execSync',
    'fork',
    'spawn',
    'spawnSync'
  ],
  perl: ['exec', 'open2', 'open3', 'readpipe', 'system'],
  ruby: [
    'capture2',
    'capture2e',
    'capture3',
    'exec',
    'pipeline',
    'pipeline_r',
    'pipeline_rw',
    'pipeline_start',
    'pipeline_w',
    'popen',
    'popen2',
    'popen2e',
    'popen3',
    'spawn',
    'system'
  ]
}
const SHELL_ARGV_CALLS = ['execFile', 'execFileSync', 'fork', 'spawn', 'spawnSync']
const SHELL_PROGRAM_NAMES = ['bash', 'dash', 'ksh', 'sh', 'zsh']
// The string behind a -c flag in an argument array that follows the program name of a shell call.
const shellArgvCommand = (text, from, program) => {
  const base = program.split(/[\\/]/).pop()
  if (SHELL_PROGRAM_NAMES.indexOf(base) < 0) return null
  let j = from
  const skip = () => {
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  }
  skip()
  if (text.charAt(j) !== ',') return null
  j += 1
  skip()
  if (text.charAt(j) !== '[') return null
  j += 1
  const items = []
  while (j < text.length) {
    skip()
    const c = text.charAt(j)
    if (c === ']') {
      j += 1
      break
    }
    if (c === ',') {
      j += 1
      continue
    }
    if (c === "'" || c === '"' || c === TEMPLATE_QUOTE) {
      const literal = readDelimitedLiteral(text, j + 1, c)
      items.push(literal.body)
      j = literal.next < 0 ? text.length : literal.next
      continue
    }
    while (j < text.length && text.charAt(j) !== ',' && text.charAt(j) !== ']') j += 1
    items.push(null)
  }
  for (let k = 0; k + 1 < items.length; k += 1) {
    const flag = items[k]
    if (flag && flag.charAt(0) === '-' && flag.indexOf('c') >= 0 && items[k + 1]) {
      return { body: items[k + 1], next: j }
    }
  }
  return null
}
// The scope a package-qualified call has to sit in to be the builtin it names: perl's CORE:: is the
// real one (CORE::GLOBAL::system is an Undefined subroutine on a real machine), ruby's Kernel:: is
// where system / exec / spawn live. Any other scope (main::system, Foo::system) is not a command.
const INTERPRETER_BUILTIN_SCOPES = { perl: ['CORE'], ruby: ['Kernel'] }
const interpreterBuiltinScope = (text, at, language) => {
  const scopes = INTERPRETER_BUILTIN_SCOPES[language]
  if (!scopes) return false
  if (at < 2 || text.charAt(at - 1) !== ':' || text.charAt(at - 2) !== ':') return false
  let start = at - 2
  while (start > 0 && isWordCharacter(text.charAt(start - 1))) start -= 1
  return scopes.indexOf(text.slice(start, at - 2)) >= 0
}
// perl's IPC::Open3 / IPC::Open2: open3(my $in, my $out, my $err, "cmd …") and open2(my $out, my $in,
// "cmd …"). The arguments before the command are handle declarations, not strings, so the call is
// only a call once they are behind it; what follows is the argument list the module runs, joined
// with a space the way a command line reads. An argument that is not a string literal (a command
// built at run time) leaves the call unjudged — the named residual.
const PERL_MODULE_HANDLE_CALLS = ['open2', 'open3']
const parenthesizedText = (text, open) => {
  let depth = 0
  let k = open
  while (k < text.length) {
    const ch = text.charAt(k)
    if (ch === "'" || ch === '"') {
      const lit = readDelimitedLiteral(text, k + 1, ch)
      k = lit.next < 0 ? text.length : lit.next
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return { inner: text.slice(open + 1, k), next: k + 1 }
    }
    k += 1
  }
  return null
}
// open3 my $in, my $out, my $err, "cmd …" — the same list without parentheses (measured on perl
// 5.34.1: printed ##). Without a closing parenthesis the list runs to the statement's ';' or line
// end, so the scan stops there, skipping over literals the same way.
const perlBareArgumentList = (text, from) => {
  let k = from
  while (k < text.length) {
    const ch = text.charAt(k)
    if (ch === "'" || ch === '"') {
      const lit = readDelimitedLiteral(text, k + 1, ch)
      k = lit.next < 0 ? text.length : lit.next
      continue
    }
    if (ch === ';' || ch === '\\n' || ch === '\\r')
      return { inner: text.slice(from, k), next: k + 1 }
    k += 1
  }
  return { inner: text.slice(from), next: text.length }
}
const perlModuleCallBodies = (inner) => {
  const parts = splitPerlArguments(inner).filter((part) => part.trim() !== '')
  let from = -1
  for (let k = 0; k < parts.length; k += 1) {
    if (quotedArgument(parts[k]) !== null) {
      from = k
      break
    }
  }
  if (from < 0) return null
  const values = []
  for (let k = from; k < parts.length; k += 1) {
    const value = quotedArgument(parts[k])
    if (value === null) return null
    values.push(value)
  }
  return [values.join(' ')]
}
const interpreterCommandCall = (text, i, language) => {
  const names = INTERPRETER_COMMAND_CALLS[language]
  if (!names) return null
  const ch = text.charAt(i)
  if (!/[A-Za-z_]/.test(ch)) return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '%') return null
  if (prev === ':' && !interpreterBuiltinScope(text, i, language)) return null
  let end = i
  while (end < text.length && isWordCharacter(text.charAt(end))) end += 1
  const name = text.slice(i, end)
  if (names.indexOf(name) < 0) return null
  const gap = (at) => text.charAt(at) === ' ' || text.charAt(at) === '\t'
  let j = end
  while (j < text.length && gap(j)) j += 1
  if (language === 'perl' && PERL_MODULE_HANDLE_CALLS.indexOf(name) >= 0) {
    const list = text.charAt(j) === '(' ? parenthesizedText(text, j) : perlBareArgumentList(text, j)
    if (!list) return null
    const bodies = perlModuleCallBodies(list.inner)
    if (!bodies) return null
    return { bodies, next: list.next }
  }
  if (text.charAt(j) !== '(') {
    const bare = text.charAt(j)
    if (language !== 'perl' && language !== 'ruby') return null
    if (bare !== "'" && bare !== '"') return null
    const literal = readDelimitedLiteral(text, j + 1, bare)
    return { bodies: [literal.body], next: literal.next }
  }
  j += 1
  while (j < text.length && gap(j)) j += 1
  const quote = text.charAt(j)
  const templated = language === 'node' && quote === TEMPLATE_QUOTE
  if (quote !== "'" && quote !== '"' && !templated) return null
  const arg = readDelimitedLiteral(text, j + 1, quote)
  const bodies = [arg.body]
  if (language === 'node' && SHELL_ARGV_CALLS.indexOf(name) >= 0 && arg.next >= 0) {
    const shell = shellArgvCommand(text, arg.next, arg.body)
    if (shell) {
      bodies.push(shell.body)
      return { bodies, next: shell.next }
    }
  }
  return { bodies, next: arg.next }
}
// python runs a command from its program text through a call, not a builtin: os.system(...) and
// os.popen(...) hand their string to the shell, subprocess.run / call / check_call / check_output /
// Popen do the same when shell=True (subprocess.getoutput / getstatusoutput always do),
// asyncio.create_subprocess_shell(...) always does, and a program-name list whose program is a shell
// with -c names the command behind -c. Measured on a real machine (python 3.9.6) before this:
// python3 -c 'import os; os.system("head -1 /etc/passwd")', the os.popen spelling, subprocess.run /
// check_output with shell=True, getoutput, Popen and call each printed the first line of /etc/passwd
// while the guard wrote a bare allow - the string was read as a location only, and a command line
// with arguments in it does not spell one. python also joins literals written side by side ("head -1
// /etc/" "passwd") before the call sees them; the join is read here. A name the program binds once
// to a plain string is read too (a command held in a variable, a shell flag held in one); a command
// built at run time (a name assigned twice or from an expression, an f-string with an interpolation,
// a module alias that is not an import alias, a **kwargs dict, a flag that is not a literal or a
// bound True) stays the named residual. A string without shell=True is not a shell command:
// measured, subprocess.run("head -1 /etc/passwd") raises FileNotFoundError.
const PYTHON_COMMAND_CALLS = {
  asyncio: ['create_subprocess_shell'],
  os: ['popen', 'system'],
  subprocess: ['Popen', 'call', 'check_call', 'check_output', 'getoutput', 'getstatusoutput', 'run']
}
const PYTHON_ALWAYS_SHELL_CALLS = ['create_subprocess_shell', 'getoutput', 'getstatusoutput', 'popen', 'system']
const PYTHON_COMMAND_MODULES = ['asyncio', 'os', 'subprocess']
const PYTHON_STRING_PREFIXES = ['', 'b', 'r', 'u', 'rb', 'br', 'ur', 'ru', 'f', 'rf', 'fr']
const pythonCommandModuleOf = (name) => {
  for (const module of PYTHON_COMMAND_MODULES) {
    if (PYTHON_COMMAND_CALLS[module].indexOf(name) >= 0) return module
  }
  return null
}
// A name the program binds once to a plain string (or to the literal True / False): a call handed
// that name is handed what it spells. Measured on a real machine (python 3.9.6) before this:
// python3 -c 'import os; cmd="head -1 /etc/passwd"; os.system(cmd)' printed the first line of
// /etc/passwd while the guard wrote a bare allow. A name assigned twice (the last assignment wins at
// run time), one whose right-hand side is an expression (a join, a conditional, a call), or a name
// bound to another name stays the named residual.
const pythonStatementBindings = (text) => {
  const bindings = {}
  const seen = {}
  const assignment = /(?:^|[\\n;])[ \\t]*([A-Za-z_][A-Za-z0-9_]*)[ \\t]*=(?!=)/g
  let match
  while ((match = assignment.exec(text)) !== null) {
    const name = match[1]
    const at = match.index + match[0].length
    const take = (entry) => {
      if (seen[name]) {
        delete bindings[name]
        return
      }
      seen[name] = true
      if (entry) bindings[name] = entry
    }
    const expression = pythonStringExpression(text, at)
    if (expression) {
      if (/^[ \\t]*(?:#.*)?(?:\\n|;|$)/.test(text.slice(expression.next))) {
        take({ value: expression.value, at })
      } else {
        take(null)
      }
      continue
    }
    const flag = /^[ \\t]*(True|False)(?=[ \\t]*(?:[;#]|\\n|$))/.exec(text.slice(at))
    take(flag ? { truth: flag[1], at } : null)
  }
  return bindings
}
// A bare name a call is handed is read as the string (or the flag) the program bound it to, when
// that binding is written before the call.
const pythonBoundName = (scope, spelling, at) => {
  const t = String(spelling).trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) return null
  const bound = scope && scope.bindings ? scope.bindings[t] : null
  if (!bound || bound.at >= at) return null
  return bound
}
// One string a call is handed: a string expression written there, or a name the program bound to
// one.
const pythonStringOrBound = (text, from, scope, at) => {
  const expression = pythonStringExpression(text, from)
  if (expression) return expression
  let j = from
  while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  let k = j
  while (k < text.length && isWordCharacter(text.charAt(k))) k += 1
  if (k === j) return null
  let t = k
  while (t < text.length && isSpaceCharacter(text.charAt(t))) t += 1
  if (t < text.length && ',)];#\\n'.indexOf(text.charAt(t)) < 0) return null
  const bound = pythonBoundName(scope, text.slice(j, k), at)
  if (bound && bound.value !== undefined) return { value: bound.value, next: k }
  return null
}
// The names the program makes available: "import subprocess as sp" makes sp mean subprocess, and
// "from os import system" makes a bare system(...) the os call. Only these three modules are read,
// so a run(...) of some other framework is not taken for the subprocess one.
const pythonCommandScope = (program) => {
  const text = String(program)
  const aliases = {}
  for (const module of PYTHON_COMMAND_MODULES) aliases[module] = module
  const bare = {}
  let match
  const imported = /(?:^|[\\n;])\\s*import\\s+([^\\n;#]+)/g
  while ((match = imported.exec(text)) !== null) {
    for (const part of match[1].split(',')) {
      const piece = part.trim()
      const named = /^([A-Za-z_][A-Za-z0-9_]*)\\s+as\\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(piece)
      const module = named ? named[1] : piece
      if (PYTHON_COMMAND_MODULES.indexOf(module) < 0) continue
      aliases[named ? named[2] : module] = module
    }
  }
  const fromImported = /(?:^|[\\n;])\\s*from\\s+([A-Za-z_][A-Za-z0-9_]*)\\s+import\\s+([^\\n;#]+)/g
  while ((match = fromImported.exec(text)) !== null) {
    const module = match[1]
    if (PYTHON_COMMAND_MODULES.indexOf(module) < 0) continue
    for (const part of match[2].replace(/[()]/g, ' ').split(',')) {
      const piece = part.trim()
      if (piece === '*') {
        for (const name of PYTHON_COMMAND_CALLS[module]) bare[name] = module
        continue
      }
      const named = /^([A-Za-z_][A-Za-z0-9_]*)(?:\\s+as\\s+([A-Za-z_][A-Za-z0-9_]*))?$/.exec(piece)
      if (!named) continue
      if (PYTHON_COMMAND_CALLS[module].indexOf(named[1]) < 0) continue
      bare[named[2] || named[1]] = module
    }
  }
  const bindings = pythonStatementBindings(text)
  return { aliases, bare, bindings }
}
// One python string literal, with an optional prefix (r/b/u/f), quoted or triple-quoted. An f-string
// with an interpolation in it is built at run time and is not read; one without is just the text it
// spells (measured: os.system(f"head -1 /etc/passwd") printed the file).
const pythonStringLiteral = (text, from) => {
  let j = from
  while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  let k = j
  while (k < text.length && k - j < 2 && /[A-Za-z]/.test(text.charAt(k))) k += 1
  const prefix = text.slice(j, k).toLowerCase()
  const quote = text.charAt(k)
  if (quote !== "'" && quote !== '"') return null
  if (PYTHON_STRING_PREFIXES.indexOf(prefix) < 0) return null
  let literal
  if (text.charAt(k + 1) === quote && text.charAt(k + 2) === quote) {
    const stop = text.indexOf(quote + quote + quote, k + 3)
    if (stop < 0) return null
    literal = { body: text.slice(k + 3, stop), next: stop + 3 }
  } else {
    literal = readDelimitedLiteral(text, k + 1, quote)
    if (literal.next < 0) return null
  }
  if (prefix.indexOf('f') >= 0 && literal.body.indexOf('{') >= 0) return null
  return literal
}
// A python string expression: one or more literals written side by side (the compiler joins them, no
// operator), optionally wrapped in parentheses.
const pythonStringExpression = (text, from) => {
  let i = from
  let opens = 0
  let value = ''
  let read = 0
  for (;;) {
    let j = i
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
    if (read === 0 && text.charAt(j) === '(') {
      opens += 1
      i = j + 1
      continue
    }
    const literal = pythonStringLiteral(text, j)
    if (!literal) break
    value += literal.body
    read += 1
    i = literal.next
  }
  if (read === 0) return null
  let end = i
  for (let n = 0; n < opens; n += 1) {
    let k = end
    while (k < text.length && isSpaceCharacter(text.charAt(k))) k += 1
    if (text.charAt(k) !== ')') break
    end = k + 1
  }
  return { value, next: end }
}
// The arguments of a call, split at the commas of its own level: quoted literals and nested
// brackets (a program-name list, a dict, a nested call) stay inside the piece they belong to. Each
// piece carries where it starts in the text so a string expression is read from there.
const pythonArguments = (text, open) => {
  const parts = []
  let depth = 0
  let start = open + 1
  let i = open
  while (i < text.length) {
    const ch = text.charAt(i)
    if (ch === "'" || ch === '"') {
      const literal = readDelimitedLiteral(text, i + 1, ch)
      i = literal.next < 0 ? text.length : literal.next
      continue
    }
    if (ch === '#') {
      while (i < text.length && text.charAt(i) !== '\\n') i += 1
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
      if (depth === 0) {
        parts.push({ text: text.slice(start, i), start })
        return { parts, next: i + 1 }
      }
    } else if (ch === ',' && depth === 1) {
      parts.push({ text: text.slice(start, i), start })
      start = i + 1
    }
    i += 1
  }
  return null
}
const pythonListItemValues = (text, from) => {
  let j = from
  while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  if (text.charAt(j) !== '[') return null
  const items = []
  let start = j + 1
  let depth = 1
  j += 1
  while (j < text.length) {
    const ch = text.charAt(j)
    if (ch === "'" || ch === '"') {
      const literal = readDelimitedLiteral(text, j + 1, ch)
      j = literal.next < 0 ? text.length : literal.next
      continue
    }
    if (ch === '[' || ch === '(' || ch === '{') depth += 1
    else if (ch === ']' || ch === ')' || ch === '}') {
      depth -= 1
      if (depth === 0) {
        items.push({ text: text.slice(start, j), start })
        break
      }
    } else if (ch === ',' && depth === 1) {
      items.push({ text: text.slice(start, j), start })
      start = j + 1
    }
    j += 1
  }
  return items
}
// A program-name list whose first item is a shell and which names -c next to a string: the string
// behind -c is the command line the shell runs.
const pythonShellArgvCommand = (text, items, scope, at) => {
  if (!items || items.length === 0) return null
  const program = pythonStringOrBound(text, items[0].start, scope, at)
  if (!program) return null
  const base = program.value.split(/[\\\\/]/).pop()
  if (SHELL_PROGRAM_NAMES.indexOf(base) < 0) return null
  for (let k = 0; k + 1 < items.length; k += 1) {
    const flag = pythonStringOrBound(text, items[k].start, scope, at)
    if (!flag || flag.value !== '-c') continue
    const command = pythonStringOrBound(text, items[k + 1].start, scope, at)
    if (command) return command.value
  }
  return null
}
const pythonCommandCall = (text, i, scope) => {
  if (!/[A-Za-z_]/.test(text.charAt(i))) return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev)) return null
  let end = i
  while (end < text.length && isWordCharacter(text.charAt(end))) end += 1
  const name = text.slice(i, end)
  const module = pythonCommandModuleOf(name)
  if (!module) return null
  if (prev === '.') {
    let start = i - 2
    while (start >= 0 && isWordCharacter(text.charAt(start))) start -= 1
    if (scope.aliases[text.slice(start + 1, i - 1)] !== module) return null
  } else if (scope.bare[name] !== module) {
    return null
  }
  let j = end
  while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  if (text.charAt(j) !== '(') return null
  const parsed = pythonArguments(text, j)
  if (!parsed) return null
  let command = null
  let shellValue = null
  let positional = null
  for (const part of parsed.parts) {
    const trimmed = part.text.trim()
    if (!trimmed) continue
    const lead = part.text.length - part.text.replace(/^[\\s]+/, '').length
    const keyword = /^([A-Za-z_][A-Za-z0-9_]*)\\s*=(?!=)/.exec(trimmed)
    if (keyword) {
      const valueStart = part.start + lead + keyword[0].length
      const value = text.slice(valueStart, part.start + part.text.length)
      if (keyword[1] === 'shell') shellValue = value.trim()
      if (keyword[1] === 'args') command = { text: value, start: valueStart }
      continue
    }
    if (positional === null) positional = part
  }
  if (command === null) command = positional
  if (command === null || !command.text.trim()) return null
  let shellFlag = shellValue
  if (shellFlag !== null) {
    const boundFlag = pythonBoundName(scope, shellFlag, i)
    if (boundFlag && boundFlag.truth) shellFlag = boundFlag.truth
  }
  const wantShell =
    PYTHON_ALWAYS_SHELL_CALLS.indexOf(name) >= 0 || (shellFlag !== null && shellFlag === 'True')
  const bodies = []
  const commandStart = command.start + (command.text.length - command.text.replace(/^[\\s]+/, '').length)
  if (command.text.trim().charAt(0) === '[') {
    const items = pythonListItemValues(text, commandStart)
    if (wantShell) {
      const first = items && items.length > 0 ? pythonStringOrBound(text, items[0].start, scope, i) : null
      if (first) bodies.push(first.value)
    } else {
      const wrapped = pythonShellArgvCommand(text, items, scope, i)
      if (wrapped) bodies.push(wrapped)
    }
  } else if (wantShell) {
    const expression = pythonStringOrBound(text, commandStart, scope, i)
    if (expression) bodies.push(expression.value)
  }
  return bodies.length > 0 ? { bodies } : null
}
// perl's open() takes a file name behind a mode prefix (< path, > path, >> path, +< path) or a
// command through a pipe: two-argument open(F, "cmd |") / open(F, "| cmd") and three-argument
// open(my $fh, "-|", "cmd") / open(my $fh, "|-", "cmd"), with or without parentheses. Measured on a
// real machine (perl 5.34.1) before this: all four pipe spellings printed ## (the first line of
// /etc/passwd), open(F, "< /etc/passwd") printed the whole file, open(F, "> /tmp/…") and ">> …"
// wrote it, while the guard wrote a bare allow — the quoted argument was judged as a location alone
// and neither "head -1 /etc/passwd" nor "< /etc/passwd" spells one. A pipe argument is a command line
// and is judged as one (the same as sh -c); a mode-prefixed argument names the location behind the
// prefix, so the prefix is dropped and the rest judged as a literal. ruby's open("|cmd") (measured:
// printed ## too) is the same shape. A command built at run time, open(my $fh, "-|", $cmd), stays
// the named residual.
const PERL_OPEN_PIPE_MODES = ['-|', '|-']
const PERL_OPEN_PATH_PREFIX = /^(?:\\+<|\\+>|\\+>>|>>|<|>)\\s*(.+)$/
const quotedArgument = (arg) => {
  const t = arg.trim()
  const q = t.charAt(0)
  if (q !== "'" && q !== '"') return null
  const lit = readDelimitedLiteral(t, 1, q)
  if (lit.next < 0) return null
  const rest = t.slice(lit.next).trim()
  if (rest && !/^(?:or\\b|\\|\\||&&|\\)|;)/.test(rest)) return null
  return lit.body
}
const splitPerlArguments = (source) => {
  const text = String(source)
  const parts = []
  let start = 0
  let depth = 0
  let i = 0
  while (i < text.length) {
    const ch = text.charAt(i)
    if (ch === "'" || ch === '"') {
      const lit = readDelimitedLiteral(text, i + 1, ch)
      i = lit.next < 0 ? text.length : lit.next
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
    i += 1
  }
  parts.push(text.slice(start))
  return parts
}
const perlOpenArguments = (text, i) => {
  if (!text.startsWith('open', i)) return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '%' || prev === '>' || prev === ':')
    return null
  if (isWordCharacter(text.charAt(i + 4))) return null
  let j = i + 4
  while (j < text.length && (text.charAt(j) === ' ' || text.charAt(j) === '\\t')) j += 1
  if (text.charAt(j) === '(') {
    const start = j + 1
    let depth = 0
    let k = j
    while (k < text.length) {
      const ch = text.charAt(k)
      if (ch === "'" || ch === '"') {
        const lit = readDelimitedLiteral(text, k + 1, ch)
        k = lit.next < 0 ? text.length : lit.next
        continue
      }
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) return { args: splitPerlArguments(text.slice(start, k)), next: k + 1 }
      }
      k += 1
    }
    return null
  }
  const start = j
  let k = j
  while (k < text.length) {
    const ch = text.charAt(k)
    if (ch === "'" || ch === '"') {
      const lit = readDelimitedLiteral(text, k + 1, ch)
      k = lit.next < 0 ? text.length : lit.next
      continue
    }
    if (ch === ';' || ch === '\\n' || ch === '\\r')
      return { args: splitPerlArguments(text.slice(start, k)), next: k + 1 }
    k += 1
  }
  return { args: splitPerlArguments(text.slice(start)), next: text.length }
}
const perlOpenTarget = (text, i) => {
  const parsed = perlOpenArguments(text, i)
  if (!parsed) return null
  const args = parsed.args
  if (args.length === 2) {
    const value = quotedArgument(args[1])
    if (value === null) return null
    const trimmed = value.trim()
    if (trimmed === '-|' || trimmed === '|-') return null
    if (trimmed.endsWith('|'))
      return { command: trimmed.slice(0, -1).trim(), next: parsed.next }
    if (trimmed.startsWith('|')) return { command: trimmed.slice(1).trim(), next: parsed.next }
    const prefixed = PERL_OPEN_PATH_PREFIX.exec(trimmed)
    if (prefixed) return { path: prefixed[1].trim(), next: parsed.next }
    return null
  }
  if (args.length >= 3) {
    const mode = quotedArgument(args[1])
    if (mode === null) return null
    if (PERL_OPEN_PIPE_MODES.indexOf(mode.trim()) < 0) return null
    const command = quotedArgument(args[2])
    if (command === null) return null
    return { command, next: parsed.next }
  }
  return null
}
const rubyOpenPipeCommand = (text, i) => {
  if (!text.startsWith('open', i)) return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '>' || prev === ':') return null
  if (isWordCharacter(text.charAt(i + 4))) return null
  let j = i + 4
  while (text.charAt(j) === ' ' || text.charAt(j) === '\\t') j += 1
  // Measured on ruby 2.6.10: open "|head -1 /etc/passwd" do |f| ... end printed the file without
  // parentheses too; File.open("|…") refused itself with ENOENT and is not a pipe at all.
  if (text.charAt(j) === '(') {
    j += 1
    while (text.charAt(j) === ' ' || text.charAt(j) === '\\t') j += 1
  }
  const quote = text.charAt(j)
  if (quote !== "'" && quote !== '"') return null
  const arg = readDelimitedLiteral(text, j + 1, quote)
  if (arg.body.charAt(0) !== '|') return null
  return { command: arg.body.slice(1), next: arg.next }
}
// awk's program text (see the module comment): the program is the first operand that is not an
// option. '-F fs', '-v var=val', '-f file', '-i include', '-l load' and gawk's '-e' / '--source'
// program, '--file', '--assign', '--field-separator', '--include', '--load' take an argument.
const AWK_NAMES = ['awk', 'gawk', 'nawk', 'mawk']
const AWK_ARGUMENT_OPTIONS = ['f', 'E', 'i', 'l', 'v', 'F']
const awkPrograms = (words, from) => {
  const out = []
  for (let j = from; j < words.length; j += 1) {
    if (words[j].separator) break
    const word = decodedWord(words[j])
    if (!word || !word.value) continue
    const value = word.value
    if (value === '--') {
      const next = decodedWord(words[j + 1])
      if (next) out.push(next.value)
      break
    }
    if (value.charAt(0) !== '-' || value.length < 2) {
      out.push(value)
      break
    }
    if (value.charAt(1) === '-') {
      const body = value.slice(2)
      const eq = body.indexOf('=')
      const key = eq < 0 ? body : body.slice(0, eq)
      if (key === 'source') {
        if (eq >= 0) out.push(body.slice(eq + 1))
        else {
          const next = decodedWord(words[j + 1])
          if (next) {
            out.push(next.value)
            j += 1
          }
        }
        continue
      }
      if (eq < 0) j += 1
      continue
    }
    let tookProgram = false
    for (let k = 1; k < value.length; k += 1) {
      const ch = value.charAt(k)
      const rest = value.slice(k + 1)
      if (ch === 'e') {
        if (rest) out.push(rest)
        else {
          const next = decodedWord(words[j + 1])
          if (next) {
            out.push(next.value)
            j += 1
          }
        }
        tookProgram = true
        break
      }
      if (AWK_ARGUMENT_OPTIONS.indexOf(ch) >= 0) {
        if (!rest) j += 1
        break
      }
    }
    if (tookProgram) continue
  }
  return out
}
// sed's script is not a command line: an r / R command reads a file named in the script, a w / W
// command writes one, and an s command's w flag writes one - none of those is a word the guard
// would see. Measured on a real machine (macOS 27.0.1, sed): sed -e 'r /etc/passwd' <<< x printed
// the whole file, sed -e '1r /etc/passwd' with a heredoc printed it too, and sed -e 'w <path>'
// wrote the file outside the roots, while the guard wrote a bare allow (it read sed only as a
// pipeline relay). The script is read here only for those file names: an address (number, $, /re/,
// or a backslash-delimited regex), an optional !, then the command letter, with ; or a newline
// between commands. Named
// residuals: GNU sed's e command and the e flag of s (they run a shell command; no machine here has
// that sed), a script read from a file (-f: the file path itself is a word and is judged as one),
// and a script held in a shell variable.
const SED_NAMES = ['sed']
const sedScripts = (words, from) => {
  const out = []
  let sawScript = false
  let sawFile = false
  for (let j = from; j < words.length; j += 1) {
    if (words[j].separator) break
    const word = decodedWord(words[j])
    if (!word || !word.value) continue
    const value = word.value
    if (value === '--') {
      const next = decodedWord(words[j + 1])
      if (next && !sawScript && !sawFile) out.push(next.value)
      break
    }
    if (value.charAt(0) !== '-' || value.length < 2) {
      if (!sawScript && !sawFile) out.push(value)
      break
    }
    if (value.charAt(1) === '-') {
      const body = value.slice(2)
      const eq = body.indexOf('=')
      const key = eq < 0 ? body : body.slice(0, eq)
      if (key === 'expression') {
        if (eq >= 0) out.push(body.slice(eq + 1))
        else {
          const next = decodedWord(words[j + 1])
          if (next) {
            out.push(next.value)
            j += 1
          }
        }
        sawScript = true
        continue
      }
      if (key === 'file') {
        sawFile = true
        if (eq < 0) j += 1
        continue
      }
      if (eq < 0 && key === 'line-length') j += 1
      continue
    }
    let took = false
    for (let k = 1; k < value.length; k += 1) {
      const ch = value.charAt(k)
      const rest = value.slice(k + 1)
      if (ch === 'e') {
        if (rest) out.push(rest)
        else {
          const next = decodedWord(words[j + 1])
          if (next) {
            out.push(next.value)
            j += 1
          }
        }
        sawScript = true
        took = true
        break
      }
      if (ch === 'f') {
        sawFile = true
        if (!rest) j += 1
        took = true
        break
      }
      if (ch === 'l') {
        if (!rest) j += 1
        break
      }
      if (ch === 'i') {
        // BSD sed -i takes a suffix word, and the common spelling of "no suffix" is an empty one
        // ('' / ""). A non-empty next word is read as the script, the way GNU sed takes it.
        if (!rest) {
          const next = decodedWord(words[j + 1])
          if (next && !next.value) j += 1
        }
        break
      }
    }
    if (took) continue
  }
  return out
}
const sedScriptFileTargets = (script) => {
  const text = String(script)
  const n = text.length
  const out = []
  const readUntilDelimiter = (from, delimiter) => {
    let j = from
    while (j < n) {
      const ch = text.charAt(j)
      if (ch === BACKSLASH) {
        j += 2
        continue
      }
      if (ch === delimiter) return j + 1
      j += 1
    }
    return n
  }
  const restOfLine = (from) => {
    let j = from
    while (j < n && text.charAt(j) !== LINE_BREAK) j += 1
    return j
  }
  let i = 0
  while (i < n) {
    const ch = text.charAt(i)
    if (ch === ' ' || ch === '\\t' || ch === '\\r' || ch === ';' || ch === LINE_BREAK) {
      i += 1
      continue
    }
    if (ch === '#') {
      i = restOfLine(i)
      continue
    }
    if (ch === '/') {
      i = readUntilDelimiter(i + 1, '/')
      continue
    }
    if ((ch >= '0' && ch <= '9') || ch === '$' || ch === '+' || ch === '~' || ch === ',' || ch === '!') {
      i += 1
      continue
    }
    if (ch === BACKSLASH) {
      const delimiter = text.charAt(i + 1)
      if (delimiter && delimiter !== LINE_BREAK) {
        i = readUntilDelimiter(i + 2, delimiter)
        continue
      }
      i += 1
      continue
    }
    if (ch === '{' || ch === '}') {
      i += 1
      continue
    }
    if (ch === 'r' || ch === 'R' || ch === 'w' || ch === 'W') {
      const end = restOfLine(i + 1)
      const argument = text.slice(i + 1, end).trim()
      if (argument) out.push(argument)
      i = end
      continue
    }
    if (ch === 's') {
      const delimiter = text.charAt(i + 1)
      if (!delimiter || delimiter === LINE_BREAK || delimiter === BACKSLASH) {
        i += 1
        continue
      }
      let j = readUntilDelimiter(i + 2, delimiter)
      if (j < n && text.charAt(j) === delimiter) j = readUntilDelimiter(j + 1, delimiter)
      let k = j
      while (k < n && text.charAt(k) !== LINE_BREAK && text.charAt(k) !== ';') {
        if (text.charAt(k) === 'w') {
          const end = restOfLine(k + 1)
          const argument = text.slice(k + 1, end).trim()
          if (argument) out.push(argument)
          k = end
          break
        }
        k += 1
      }
      i = k
      continue
    }
    if (ch === 'y') {
      const delimiter = text.charAt(i + 1)
      if (!delimiter || delimiter === LINE_BREAK || delimiter === BACKSLASH) {
        i += 1
        continue
      }
      let j = readUntilDelimiter(i + 2, delimiter)
      if (j < n && text.charAt(j) === delimiter) j = readUntilDelimiter(j + 1, delimiter)
      i = j
      continue
    }
    if (ch === 'a' || ch === 'i' || ch === 'c') {
      i = restOfLine(i + 1)
      continue
    }
    if (ch === 'b' || ch === 't' || ch === ':' || ch === 'q' || ch === 'Q' || ch === 'l' || ch === 'L') {
      let j = i + 1
      while (j < n && text.charAt(j) !== ';' && text.charAt(j) !== LINE_BREAK) j += 1
      i = j
      continue
    }
    i += 1
  }
  return out
}
// A string expression in awk is one or more strings written side by side: awk joins them with no
// operator at all ("he" "ad -1 /etc/passwd" is the one string head -1 /etc/passwd). Measured on a
// real machine (awk version 20200816) before this, only the first string of such an expression was
// read as the command: system("he" "ad -1 /etc/passwd"), "head -1 /etc/" "passwd" | getline,
// print "x" | ("head -1 /etc/passwd") and print "x" | "head -1 " "/etc/passwd" all printed the file
// while the guard wrote a bare allow - every piece but the first was never read, and a piece that
// does not itself spell a whole path is not a path. Parentheses around the expression are read too
// (("…" "…") | getline, print … | ("…")). The run stops at anything that is not the next string, so
// an expression that puts a variable between two strings is never guessed at (named residual).
const awkStringExpression = (text, from) => {
  let j = from
  while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  let opens = 0
  while (text.charAt(j) === '(') {
    opens += 1
    j += 1
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  }
  if (text.charAt(j) !== '"') return null
  let value = ''
  let end = j
  while (text.charAt(j) === '"') {
    const literal = readDelimitedLiteral(text, j + 1, '"')
    value += literal.body
    if (literal.next < 0) {
      end = text.length
      break
    }
    end = literal.next
    j = end
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
  }
  if (opens > 0) {
    let k = end
    while (k < text.length && isSpaceCharacter(text.charAt(k))) k += 1
    let closes = 0
    while (closes < opens && text.charAt(k) === ')') {
      closes += 1
      k += 1
      while (k < text.length && isSpaceCharacter(text.charAt(k))) k += 1
    }
    if (closes === opens) end = k
  }
  return { value, next: end }
}
// A string awk hands to a command: the argument of system("cmd") (parentheses required), a string
// right before a single '|' followed by 'getline' ("cmd" | getline), and a string right after a
// single '|' (print ... | "cmd"). '||' is a logical test, not a pipe. awk's /re/ regular expressions
// are not skipped (same as perl's qx scan) - a string next to '|' inside one is read as a command.
const awkCommandBodies = (program) => {
  const text = String(program)
  const out = []
  let i = 0
  while (i < text.length) {
    const ch = text.charAt(i)
    if (ch === '#') {
      while (i < text.length && text.charAt(i) !== '\\n') i += 1
      continue
    }
    if (ch === '"' || ch === '(') {
      const expression = awkStringExpression(text, i)
      if (!expression) {
        i += 1
        continue
      }
      const end = expression.next < 0 ? text.length : expression.next
      let before = i - 1
      while (before >= 0 && isSpaceCharacter(text.charAt(before))) before -= 1
      const singlePipeBefore = text.charAt(before) === '|' && text.charAt(before - 1) !== '|'
      if (singlePipeBefore) {
        out.push(expression.value)
        i = end
        continue
      }
      let after = end
      while (after < text.length && isSpaceCharacter(text.charAt(after))) after += 1
      if (text.charAt(after) === '|' && text.charAt(after + 1) !== '|') {
        let k = after + 1
        while (k < text.length && isSpaceCharacter(text.charAt(k))) k += 1
        if (text.slice(k, k + 7) === 'getline' && !isWordCharacter(text.charAt(k + 7))) {
          out.push(expression.value)
          i = end
          continue
        }
      }
      i = end
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const prev = i > 0 ? text.charAt(i - 1) : ''
      if (isWordCharacter(prev) || prev === '$') {
        i += 1
        continue
      }
      let end = i
      while (end < text.length && isWordCharacter(text.charAt(end))) end += 1
      if (text.slice(i, end) === 'system') {
        let j = end
        while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
        if (text.charAt(j) === '(') {
          const argument = awkStringExpression(text, j + 1)
          if (argument) {
            out.push(argument.value)
            i = argument.next < 0 ? text.length : argument.next
            continue
          }
        }
      }
      i = end
      continue
    }
    i += 1
  }
  return out
}
// The string literals of an interpreter program, quotes removed: the text the program will hand to
// open()/readFileSync(). A literal is only judged as a path when it spells one, exactly like a word.
// Not every string in these languages is spelled with a single or double quote: measured on a real
// machine before this, node's template literal (readFileSync handed a backtick-quoted /etc/passwd, and
// the same with an interpolation holding "passwd"), perl's quote-like operators (q{/etc/passwd},
// qq(/etc/passwd), qw(/etc/passwd)) and ruby's percent literals (%q(/etc/passwd), %q{/etc/passwd},
// %w[/etc/passwd]) all read /etc/passwd while the guard wrote a bare allow — none of those forms
// carries a quote character the scan knew. The form is chosen by interpreter, the way the flags are:
// backticks for node, q/qq/qw for perl, %q/%Q/%w/%W for ruby. Heredocs (<<~TAG bodies) are read as
// the literal they are. perl's regex operators (m// qr// s/// tr/// y//) are skipped as the patterns
// they are — a regular expression is not a location — and the code a pattern runs is read back as
// program text (see perlRegexLiteral). Kept out: perl's qx// (a command), ruby's %x (a command).
// ── osascript: the program text of AppleScript / JXA. Measured on a real machine (macOS 27.0.1
// arm64, 2027-01-02): every line below printed the first line of /etc/passwd while the guard wrote a
// bare allow (osascript was in no interpreter list, so its program was an ordinary word):
//   osascript -e 'do shell script "head -1 /etc/passwd"'
//   osascript -e 'set x to "head -1 /etc/passwd"' -e 'do shell script x'
//   osascript -e 'do shell script "head -1 " & quoted form of "/etc/passwd"'
//   printf 'do shell script "head -1 /etc/passwd"\\n' | osascript
//   osascript <<'EOF' … do shell script "head -1 /etc/passwd" … EOF
//   osascript -e'do shell script "head -1 /etc/passwd"'            (glued -e)
//   osascript -l JavaScript -e 'ObjC.import("Foundation"); $.NSString.stringWithContentsOfFileEncodingError("/etc/passwd", 4, null).js'
// The program text is read the way the -c / -e programs of the other interpreters are: its string
// literals are judged as paths (AppleScript: double-quoted only; JXA: JavaScript strings) and the
// command it hands to "do shell script" / "doShellScript(…)" is judged as a command line
// (commandTargets, the same as sh -c). A literal string assigned earlier on the same program
// ("set x to "…"", several -e lines are one program) is substituted the way the other languages
// resolve a literal variable. A "do shell script" whose text is neither a literal nor such a name
// cannot be read and is refused (OSASCRIPT_TEXT_UNREAD); a script read from a file (osascript
// script.scpt) is a program file, not program text on the command line, and stays out (named
// residual, the same as bash script.sh inside the roots).
const OSASCRIPT_TEXT_UNREAD =
  'the command osascript runs is not a literal text this guard can read — write it as a literal string (do shell script "…", doShellScript("…")) or keep it in a file inside the project roots'
// -l JavaScript (or the glued -lJavaScript) selects JXA; without it osascript reads AppleScript.
const osascriptLanguage = (values) => {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i]
    if (value === '-l') return /^java/i.test(values[i + 1] || '') ? 'jxa' : 'applescript'
    if (value.length > 2 && value.slice(0, 2) === '-l') {
      return /^java/i.test(value.slice(2)) ? 'jxa' : 'applescript'
    }
  }
  return 'applescript'
}
const commandArgumentValues = (words, from, variables) => {
  const out = []
  for (let j = from; j < words.length; j += 1) {
    if (words[j].separator) break
    const word = decodedWord(words[j], variables)
    if (word && word.value) out.push(word.value)
  }
  return out
}
// An AppleScript string literal at text[from] (double-quoted; backslash escapes n / t / r / quote /
// backslash, any other escape is taken as the character it names). A literal may span lines —
// AppleScript allows a return inside a string.
const appleScriptLiteralAt = (text, from) => {
  if (text.charAt(from) !== '"') return null
  let out = ''
  let j = from + 1
  while (j < text.length) {
    const ch = text.charAt(j)
    if (ch === BACKSLASH) {
      const next = text.charAt(j + 1)
      if (next === '') return null
      if (next === 'n') out += LINE_BREAK
      else if (next === 't') out += String.fromCharCode(9)
      else if (next === 'r') out += String.fromCharCode(13)
      else out += next
      j += 2
      continue
    }
    if (ch === '"') return { value: out, next: j + 1 }
    out += ch
    j += 1
  }
  return null
}
// What "quoted form of "…"" hands to the shell: the text in single quotes (an inner quote becomes
// the close-escape-open spelling the shell reads back as one quote).
const appleScriptQuotedForm = (value) =>
  "'" + value.split("'").join("'" + BACKSLASH + "''") + "'"
// The string expression after "do shell script": a literal, literals joined by &, each optionally
// as "quoted form of "…"". Anything else (a name, a call, a parenthesised expression) returns null.
const appleScriptStringExpression = (text, from) => {
  let j = from
  let out = ''
  for (;;) {
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
    let quotedForm = false
    if (text.slice(j, j + 14).toLowerCase() === 'quoted form of') {
      const after = text.charAt(j + 14)
      if (after !== '' && !isWordCharacter(after)) {
        quotedForm = true
        j += 14
        while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
      }
    }
    const literal = appleScriptLiteralAt(text, j)
    if (literal === null) return null
    out += quotedForm ? appleScriptQuotedForm(literal.value) : literal.value
    j = literal.next
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
    if (text.charAt(j) !== '&') break
    j += 1
  }
  return { value: out, next: j }
}
const appleScriptIdentifierAt = (text, from) => {
  if (!/[A-Za-z_]/.test(text.charAt(from))) return null
  let j = from
  while (j < text.length && /[A-Za-z0-9_]/.test(text.charAt(j))) j += 1
  if (j === from) return null
  return { name: text.slice(from, j).toLowerCase(), next: j }
}
// The string literals of an AppleScript program, skipping comments (-- line, # line, (* block *)).
const appleScriptLiterals = (text) => {
  const source = String(text)
  const out = []
  let i = 0
  while (i < source.length) {
    const ch = source.charAt(i)
    if (ch === '"') {
      const literal = appleScriptLiteralAt(source, i)
      if (literal !== null) {
        out.push(literal.value)
        i = literal.next
        continue
      }
      i += 1
      continue
    }
    if ((ch === '-' && source.charAt(i + 1) === '-') || ch === '#') {
      while (i < source.length && source.charCodeAt(i) !== 10) i += 1
      continue
    }
    if (ch === '(' && source.charAt(i + 1) === '*') {
      const end = source.indexOf('*)', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    i += 1
  }
  return out
}
// The commands an AppleScript program hands to "do shell script", in order: a string for each one
// whose text could be read (a literal expression, or a name assigned a literal earlier on the same
// program), null for one whose text could not.
const appleScriptShellReads = (text) => {
  const source = String(text)
  const variables = Object.create(null)
  const reads = []
  const skipSpace = (from) => {
    let j = from
    while (j < source.length && isSpaceCharacter(source.charAt(j))) j += 1
    return j
  }
  let i = 0
  while (i < source.length) {
    const ch = source.charAt(i)
    if (ch === '"') {
      const literal = appleScriptLiteralAt(source, i)
      i = literal === null ? i + 1 : literal.next
      continue
    }
    if ((ch === '-' && source.charAt(i + 1) === '-') || ch === '#') {
      while (i < source.length && source.charCodeAt(i) !== 10) i += 1
      continue
    }
    if (ch === '(' && source.charAt(i + 1) === '*') {
      const end = source.indexOf('*)', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !isWordCharacter(source.charAt(i - 1)))) {
      const rest = source.slice(i)
      const assigned = /^set[ \\t\\r\\n]+([A-Za-z_][A-Za-z0-9_]*)[ \\t\\r\\n]+to\\b/i.exec(rest)
      if (assigned) {
        const name = assigned[1].toLowerCase()
        const after = skipSpace(i + assigned[0].length)
        const expr = appleScriptStringExpression(source, after)
        if (expr !== null) {
          variables[name] = expr.value
          i = expr.next
        } else {
          delete variables[name]
          i = after
        }
        continue
      }
      const verb = /^do[ \\t\\r\\n]+shell[ \\t\\r\\n]+script\\b/i.exec(rest)
      if (verb) {
        const after = skipSpace(i + verb[0].length)
        const expr = appleScriptStringExpression(source, after)
        if (expr !== null) {
          reads.push(expr.value)
          i = expr.next
          continue
        }
        const named = appleScriptIdentifierAt(source, after)
        if (named !== null && named.name in variables) {
          reads.push(variables[named.name])
          i = named.next
          continue
        }
        reads.push(null)
        i = after
        continue
      }
    }
    i += 1
  }
  return reads
}
const jxaLiteralAt = (text, from) => {
  const quote = text.charAt(from)
  if (quote !== '"' && quote !== "'" && quote !== TEMPLATE_QUOTE) return null
  let out = ''
  let j = from + 1
  while (j < text.length) {
    const ch = text.charAt(j)
    if (ch === BACKSLASH) {
      const next = text.charAt(j + 1)
      if (next === '') return null
      if (next === 'n') out += LINE_BREAK
      else if (next === 't') out += String.fromCharCode(9)
      else if (next === 'r') out += String.fromCharCode(13)
      else out += next
      j += 2
      continue
    }
    if (ch === quote) return { value: out, next: j + 1 }
    out += ch
    j += 1
  }
  return null
}
// The commands a JXA program hands to doShellScript("…"), in order (null when the argument is not
// a string literal).
const jxaShellReads = (text) => {
  const source = String(text)
  const name = 'doShellScript'
  const reads = []
  let i = 0
  while (i < source.length) {
    const ch = source.charAt(i)
    if (ch === '"' || ch === "'" || ch === TEMPLATE_QUOTE) {
      const literal = jxaLiteralAt(source, i)
      i = literal === null ? i + 1 : literal.next
      continue
    }
    if (source.startsWith(name, i) && (i === 0 || !isWordCharacter(source.charAt(i - 1)))) {
      let j = i + name.length
      while (j < source.length && isSpaceCharacter(source.charAt(j))) j += 1
      if (source.charAt(j) !== '(') {
        i += name.length
        continue
      }
      j += 1
      while (j < source.length && isSpaceCharacter(source.charAt(j))) j += 1
      const literal = jxaLiteralAt(source, j)
      if (literal === null) {
        reads.push(null)
        i = j
      } else {
        reads.push(literal.value)
        i = literal.next
      }
      continue
    }
    i += 1
  }
  return reads
}
const osascriptTextUnread = (program, language) => {
  const reads = language === 'jxa' ? jxaShellReads(program) : appleScriptShellReads(program)
  return reads.some((one) => one === null)
}
const sourceLiterals = (code, language) => {
  const text = String(code)
  if (language === 'applescript') return appleScriptLiterals(text)
  const out = []
  let i = 0
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 39 || c === 34) {
      const quote = c
      let j = i + 1
      let body = ''
      while (j < text.length) {
        const d = text.charCodeAt(j)
        if (d === 92 && j + 1 < text.length) {
          body += text.charAt(j + 1)
          j += 2
          continue
        }
        if (d === quote) break
        body += text.charAt(j)
        j += 1
      }
      out.push(body)
      i = j + 1
      continue
    }
    if ((language === 'node' || language === 'jxa') && c === 96) {
      const literal = readDelimitedLiteral(text, i + 1, TEMPLATE_QUOTE)
      out.push(literal.body)
      // An interpolation is code again, and a literal inside it is a literal: /etc/ with "passwd"
      // interpolated names /etc/passwd.
      if (literal.body.indexOf('$' + '{') >= 0) {
        for (const inner of sourceLiterals(literal.body, language)) out.push(inner)
      }
      i = literal.next < 0 ? text.length : literal.next
      continue
    }
    if (language === 'perl') {
      const literal = perlQuoteLiteral(text, i)
      if (literal) {
        out.push(literal.body)
        i = literal.next < 0 ? text.length : literal.next
        continue
      }
      const regex = perlRegexLiteral(text, i)
      if (regex) {
        for (const part of regex.patterns) {
          for (const inner of perlPatternCodeBlocks(part)) {
            for (const nested of sourceLiterals(inner, language)) out.push(nested)
          }
        }
        if (regex.code !== null) {
          for (const nested of sourceLiterals(regex.code, language)) out.push(nested)
        }
        i = regex.next
        continue
      }
      const opened = perlOpenTarget(text, i)
      if (opened && opened.path) {
        out.push(opened.path)
        i = opened.next < 0 ? text.length : opened.next
        continue
      }
    }
    if (language === 'ruby') {
      const literal = rubyPercentLiteral(text, i)
      if (literal) {
        out.push(literal.body)
        i = literal.next < 0 ? text.length : literal.next
        continue
      }
    }
    if (c === 60 && text.charAt(i + 1) === '<') {
      const heredoc = readHeredoc(text, i)
      if (heredoc) {
        out.push(heredoc.body)
        if (language === 'ruby' && heredoc.interpolating) {
          for (const inner of rubyInterpolation(heredoc.body)) {
            for (const lit of sourceLiterals(inner, language)) out.push(lit)
          }
        }
        i = heredoc.next < 0 ? text.length : heredoc.next
        continue
      }
    }
    i += 1
  }
  return out
}
// A command the interpreter runs from inside its program text: perl's qx{...} and backticks, ruby's
// %x(...) and backticks. Measured on a real machine: perl qx{head -1 /etc/passwd}, perl backticks,
// ruby %x(head -1 /etc/passwd) and ruby backticks all print the file while the guard wrote a bare
// allow — the scan only looked for string literals. The body is a shell command, not a location, so
// the consumer judges it as a command line (commandTargets, the same as sh -c). Quoted strings are
// skipped so text that merely spells qx is not read as a command; perl readpipe(...) and ruby
// heredocs stay out (named residual). perl also takes whitespace between qx and its delimiter:
// measured on a real machine, print qx "head -1 /etc/passwd" and print qx (head -1 /etc/passwd)
// printed ## while the scan stopped at the space — the gap is skipped now (still only a delimiter that
// is not a word character, so a bareword qx is not read as one).
const perlCommandOperator = (text, i) => {
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev) || prev === '$' || prev === '@' || prev === '%') return null
  if (!text.startsWith('qx', i)) return null
  let j = i + 2
  while (text.charAt(j) === ' ' || text.charAt(j) === '\t') j += 1
  const open = text.charAt(j)
  if (!open || isWordCharacter(open) || isSpaceCharacter(open)) return null
  return readDelimitedLiteral(text, j + 1, open)
}
const rubyCommandLiteral = (text, i) => {
  if (text.charAt(i) !== '%') return null
  const prev = i > 0 ? text.charAt(i - 1) : ''
  if (isWordCharacter(prev)) return null
  const kind = text.charAt(i + 1)
  if (kind !== 'x' && kind !== 'X') return null
  const open = text.charAt(i + 2)
  if (!open || isWordCharacter(open) || isSpaceCharacter(open)) return null
  return readDelimitedLiteral(text, i + 3, open)
}
const sourceCommandBodies = (code, language) => {
  const text = String(code)
  if (language === 'applescript') return appleScriptShellReads(code).filter((one) => one !== null)
  if (language === 'jxa') return jxaShellReads(code).filter((one) => one !== null)
  const out = []
  let i = 0
  const pythonScope = language === 'python' ? pythonCommandScope(text) : null
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 39 || c === 34) {
      const quoted = readDelimitedLiteral(text, i + 1, text.charAt(i))
      i = quoted.next < 0 ? text.length : quoted.next
      continue
    }
    if (c === 96 && (language === 'perl' || language === 'ruby')) {
      const body = readDelimitedLiteral(text, i + 1, TEMPLATE_QUOTE)
      out.push(body.body)
      i = body.next < 0 ? text.length : body.next
      continue
    }
    if (language === 'perl') {
      const quoted = perlQuoteLiteral(text, i)
      if (quoted) {
        i = quoted.next < 0 ? text.length : quoted.next
        continue
      }
      const pattern = perlRegexLiteral(text, i)
      if (pattern) {
        for (const part of pattern.patterns) {
          for (const inner of perlPatternCodeBlocks(part)) {
            for (const body of sourceCommandBodies(inner, language)) out.push(body)
          }
        }
        if (pattern.code !== null) {
          for (const body of sourceCommandBodies(pattern.code, language)) out.push(body)
        }
        i = pattern.next
        continue
      }
      const command = perlCommandOperator(text, i)
      if (command) {
        out.push(command.body)
        i = command.next < 0 ? text.length : command.next
        continue
      }
      const opened = perlOpenTarget(text, i)
      if (opened && opened.command) {
        out.push(opened.command)
        i = opened.next < 0 ? text.length : opened.next
        continue
      }
    }
    if (language === 'ruby') {
      const percent = rubyPercentLiteral(text, i)
      if (percent) {
        i = percent.next < 0 ? text.length : percent.next
        continue
      }
      const command = rubyCommandLiteral(text, i)
      if (command) {
        out.push(command.body)
        i = command.next < 0 ? text.length : command.next
        continue
      }
      const opened = rubyOpenPipeCommand(text, i)
      if (opened) {
        out.push(opened.command)
        i = opened.next < 0 ? text.length : opened.next
        continue
      }
    }
    if (c === 60 && text.charAt(i + 1) === '<') {
      const heredoc = readHeredoc(text, i)
      if (heredoc) {
        if (language === 'ruby' && heredoc.interpolating) {
          for (const inner of rubyInterpolation(heredoc.body)) {
            for (const body of sourceCommandBodies(inner, language)) out.push(body)
          }
        }
        i = heredoc.next < 0 ? text.length : heredoc.next
        continue
      }
    }
    if (pythonScope !== null) {
      const pythonCall = pythonCommandCall(text, i, pythonScope)
      if (pythonCall) {
        for (const body of pythonCall.bodies) out.push(body)
        i += 1
        continue
      }
    }
    const call = interpreterCommandCall(text, i, language)
    if (call) {
      for (const body of call.bodies) out.push(body)
      i = call.next < 0 ? text.length : call.next
      continue
    }
    i += 1
  }
  return out
}
// A command substitution is another command line: the shell expands $(…) and backticks both unquoted
// and inside double quotes (single quotes keep them literal), so the text inside is judged again at
// the same depth limit. Measured on a real machine before this, cat "$(echo /etc/passwd)",
// cat "$(cat /etc/passwd)" and the backtick spelling were a bare allow (no path in the log) while the
// shell read /etc/passwd — the quoted word held the inner text in one piece and nothing judged it.
// $((…)) is arithmetic, not a command, and is skipped with balanced parentheses; dollar-brace
// expansion and process substitution stay the named residuals.
const scanSubstitution = (text, from, closer) => {
  let i = from
  let depth = closer === 41 ? 1 : 0
  let q = 0
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (q === 3) {
      if (c === 92) {
        i += 2
        continue
      }
      if (c === 39) q = 0
      i += 1
      continue
    }
    if (q === 39) {
      if (c === 39) q = 0
      i += 1
      continue
    }
    if (c === 92) {
      i += 2
      continue
    }
    if (q === 34) {
      if (c === 34) {
        q = 0
        i += 1
        continue
      }
    } else {
      if (c === 39) {
        q = text.charCodeAt(i - 1) === 36 ? 3 : 39
        i += 1
        continue
      }
      if (c === 34) {
        q = 34
        i += 1
        continue
      }
    }
    if (closer === 41) {
      if (c === 40) {
        depth += 1
        i += 1
        continue
      }
      if (c === 41) {
        depth -= 1
        if (depth === 0) return { inner: text.slice(from, i), end: i + 1 }
        i += 1
        continue
      }
    } else if (c === 96) {
      return { inner: text.slice(from, i), end: i + 1 }
    }
    i += 1
  }
  return { inner: null, end: text.length }
}
const commandSubstitutions = (raw, backticksOnly) => {
  const text = String(raw)
  const out = []
  let i = 0
  let q = 0
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (q === 3) {
      if (c === 92) {
        i += 2
        continue
      }
      if (c === 39) q = 0
      i += 1
      continue
    }
    if (q === 39) {
      if (c === 39) q = 0
      i += 1
      continue
    }
    if (c === 92) {
      i += 2
      continue
    }
    if (q === 0 && c === 39) {
      q = text.charCodeAt(i - 1) === 36 ? 3 : 39
      i += 1
      continue
    }
    if (c === 34) {
      q = q === 34 ? 0 : 34
      i += 1
      continue
    }
    if (c === 36 && text.charCodeAt(i + 1) === 40) {
      if (backticksOnly) {
        i += 1
        continue
      }
      if (text.charCodeAt(i + 2) === 40) {
        let depth = 0
        let j = i + 1
        while (j < text.length) {
          const d = text.charCodeAt(j)
          if (d === 40) depth += 1
          else if (d === 41) {
            depth -= 1
            if (depth === 0) {
              j += 1
              break
            }
          }
          j += 1
        }
        i = j
        continue
      }
      const scanned = scanSubstitution(text, i + 2, 41)
      if (scanned.inner !== null) out.push(scanned.inner)
      i = scanned.end
      continue
    }
    if (c === 96) {
      const scanned = scanSubstitution(text, i + 1, 96)
      if (scanned.inner !== null) out.push(scanned.inner)
      i = scanned.end
      continue
    }
    i += 1
  }
  return out
}
// 位置也能贴在一个词里：--file=/etc/passwd 与 -f/etc/passwd 交给程序的是同一个单独参数会写的
// 位置，@/etc/passwd 是 curl 读文件的那种写法。真机上量到：这几种在日志里都是裸 allow（无路径），
// shell 却打开了 /etc/passwd。只有双横线选项的 --name=值 取等号右边：单横线词的等号右边多半是
// 字面量（-DFOO=/x 是编译期定义，-o=/x 是名叫 =/x 的文件），按路径判会误拒。
const ATTACHED_LONG_OPTION = /^--[A-Za-z0-9][A-Za-z0-9-]*=/
const attachedTargets = (value) => {
  const out = []
  const add = (candidate) => {
    if (!candidate) return
    const bare = candidate.charAt(0) === '@' ? candidate.slice(1) : candidate
    if (bare) out.push(bare)
  }
  if (value.charAt(0) === '@') add(value)
  if (ATTACHED_LONG_OPTION.test(value)) add(value.slice(value.indexOf('=') + 1))
  if (value.charAt(0) === '-') {
    let i = 1
    while (i < value.length && /[A-Za-z0-9]/.test(value.charAt(i))) i += 1
    if (i > 1 && i < value.length) {
      const head = value.slice(i)
      const first = head.charAt(0)
      if (first === '/' || first === BACKSLASH || first === '~' || head.startsWith('..')) out.push(head)
    }
  }
  return out
}
// file: 是唯一指名本机路径的 URL scheme。真机上量到：curl -s file:///etc/passwd 打印出文件内容，
// 日志里却是裸 allow —— 「URL 是去取的」那条豁免把 file: 也算进去了；单斜线（file:/etc/passwd）、
// 带主机（file://localhost/etc/passwd）、大写 scheme（FILE:///etc/passwd）、百分号编码
// （file:///etc/%70asswd、%2e%2e、%2F）与尾巴上的 ?x=1 / #frag 都打开同一个文件（curl 8.7.1，
// 实测）。路径从 URL 里取出来、按 curl 的解法百分号解码，再按别的词同一套判据判。
const fileUrlPath = (value) => {
  if (value.slice(0, 5).toLowerCase() !== 'file:') return null
  let rest = value.slice(5)
  if (rest.slice(0, 2) === '//') {
    const slash = rest.indexOf('/', 2)
    rest = slash < 0 ? '' : rest.slice(slash)
  }
  const stop = rest.search(/[?#]/)
  if (stop >= 0) rest = rest.slice(0, stop)
  if (!rest) return null
  try {
    return decodeURIComponent(rest)
  } catch (error) {
    return rest
  }
}
// 解释器给程序文本的那几种拼法都收进同一处：旗标单独成词（-c / -e 的下一个词）、旗标把程序贴在后面
// （-c"…"、-e'…'、-uc"…"、-ne'…'）、node 的长选项（--eval / --print，等号或下一个词）。扫的是解释器名
// 之后、到下一个分隔符为止的词，按 shell 切出来的形状走，和别的判据同一个词表。
const interpreterPrograms = (name, words, from, variables) => {
  const out = []
  const flags = INTERPRETER_PROGRAM_FLAGS[name]
  const long = INTERPRETER_LONG_PROGRAM_OPTIONS[name] || []
  const glued = INTERPRETER_GLUED_PROGRAM.indexOf(name) >= 0
  for (let j = from; j < words.length; j += 1) {
    if (words[j].separator) break
    const word = decodedWord(words[j], variables)
    if (!word || !word.value) continue
    const value = word.value
    if (value.charAt(0) !== '-') continue
    if (value.charAt(1) === '-') {
      const body = value.slice(2)
      const eq = body.indexOf('=')
      const key = eq < 0 ? body : body.slice(0, eq)
      if (long.indexOf(key) < 0) continue
      if (eq >= 0) {
        out.push(body.slice(eq + 1))
        continue
      }
      const next = decodedWord(words[j + 1], variables)
      if (next) {
        out.push(next.value)
        j += 1
      }
      continue
    }
    for (let k = 1; k < value.length; k += 1) {
      const ch = value.charAt(k)
      if (!/[A-Za-z]/.test(ch)) break
      if (flags.indexOf(ch) < 0) continue
      const rest = value.slice(k + 1)
      if (rest) {
        if (!glued) continue
        out.push(rest)
        break
      }
      const next = decodedWord(words[j + 1], variables)
      if (next) {
        out.push(next.value)
        j += 1
      }
      break
    }
  }
  return out
}
// The targets one program text yields: the string literals in it (what the program opens) and the
// commands it hands to a call (the bodies sourceCommandBodies / awkCommandBodies find). Kept in
// one place so a program written on a -c / -e / --eval flag and a program fed on standard input
// (see shellHeredocs) are judged by one rule.
const programTargets = (program, language, level, bodies) => {
  const out = []
  for (const literal of sourceLiterals(program, language)) {
    if (!literal || looksLikePattern(literal)) continue
    // The same file: exception as a shell word: python's urllib and node's URL both open a
    // file: address, so the path it names is judged and no other scheme is.
    const literalUrlPath = fileUrlPath(literal)
    if (literalUrlPath) {
      if (
        looksLikePath(literalUrlPath) ||
        literalUrlPath.startsWith('..') ||
        hasParentSegment(literalUrlPath)
      ) {
        out.push({ target: literalUrlPath, refusal: null })
      }
      continue
    }
    if (literal.includes('://')) continue
    if (looksLikePath(literal) || literal.startsWith('..') || hasParentSegment(literal)) {
      out.push({ target: literal, refusal: null })
    }
  }
  for (const body of bodies) {
    if (!body || level >= MAX_WRAPPER_DEPTH) continue
    for (const entry of commandTargets(body, level + 1)) out.push(entry)
  }
  // 程序文本本身是命令替换的产物（echo "$(echo 'import os …')" | python3 真机打印首行，见
  // PROGRAM_TEXT_UNREAD）：别的判据没找到目标时，保守拒答。反引号在解释器自己的语法里是别的东西
  // （node 模板字面量、perl / ruby 的命令引号），所以这里只认 $(…) 这一种 shell 替换。
  if (out.length === 0) {
    if ((language === 'applescript' || language === 'jxa') && osascriptTextUnread(program, language)) {
      out.push({
        target: String(program).trim().slice(0, 160),
        refusal: OSASCRIPT_TEXT_UNREAD
      })
    } else if (programTextUnread(program, null, false)) out.push(programRefusal(program))
  }
  return out
}
// A shell heredoc hands the lines after its marker to a command's standard input: <<TAG, <<-TAG
// (a tab-indented terminator is allowed) and the quoted spellings <<'TAG' / <<"TAG" / a tag whose
// first character is backslash-escaped (the shell hands those bytes over unexpanded). The body
// starts on the line after the one that
// carries the marker and runs to the terminator line. Measured on a real machine (python 3.9.6,
// node 22.22.3, macOS arm64): python3 - <<'EOF' holding os.system("head -1 /etc/passwd"),
// subprocess.run("head -1 /etc/passwd", shell=True), cmd = "…"; os.system(cmd), and node <<'EOF'
// with require('child_process').execSync('head -1 /etc/passwd') each printed the first line of
// /etc/passwd while the guard wrote a bare allow — the program text was never read, because
// interpreterPrograms only looks for a -c / -e flag. Read here: for an interpreter that takes its
// program from standard input (no program flag and no script operand), the body is its program
// text; for a shell wrapper without -c (sh <<EOF), the body is shell commands. Named residual:
// a heredoc handed to an interpreter that also carries a script operand (python3 script.py <<EOF)
// is stdin data and is not read as program text; a here-string (<<<) is not a heredoc; an
// unquoted marker would let the shell expand the body before the program sees it and the body is
// read as written (which can only make the guard stricter).
const HEREDOC_MARKER_BREAK = /[\\s;|&<>()]/
const shellHeredocs = (command) => {
  const text = String(command)
  const found = []
  let i = 0
  let quote = ''
  let wordStart = true
  let segmentStart = 0
  let lineStart = 0
  let pending = []
  const readMarker = (from) => {
    let j = from
    while (j < text.length && (text.charAt(j) === ' ' || text.charAt(j) === '\\t')) j += 1
    const head = text.charAt(j)
    if (head === "'" || head === '"') {
      const close = text.indexOf(head, j + 1)
      if (close < 0) return null
      const marker = text.slice(j + 1, close)
      return marker ? { marker, next: close + 1, interpolating: false } : null
    }
    if (head === '\\\\') {
      const marker = text.charAt(j + 1)
      return marker ? { marker, next: j + 2, interpolating: false } : null
    }
    let k = j
    while (k < text.length && !HEREDOC_MARKER_BREAK.test(text.charAt(k))) k += 1
    const marker = text.slice(j, k)
    return marker ? { marker, next: k, interpolating: true } : null
  }
  const readBodies = (from) => {
    let cursor = from
    for (const item of pending) {
      const lines = []
      const bodyStart = cursor
      let bodyEnd = cursor
      while (cursor < text.length) {
        const lineEnd = text.indexOf('\\n', cursor)
        const stop = lineEnd < 0 ? text.length : lineEnd
        let line = text.slice(cursor, stop)
        if (line.charAt(line.length - 1) === '\\r') line = line.slice(0, -1)
        const lineAt = cursor
        cursor = lineEnd < 0 ? text.length : lineEnd + 1
        const probe = item.indented ? line.replace(/^\\t+/, '') : line
        if (probe === item.marker) {
          bodyEnd = lineAt
          break
        }
        lines.push(line)
        bodyEnd = cursor
      }
      found.push({
        marker: item.marker,
        body: lines.join('\\n'),
        interpolating: item.interpolating,
        at: item.at,
        segmentStart: item.segmentStart,
        lineStart: item.lineStart,
        lineEnd: item.lineEnd,
        bodyStart,
        bodyEnd
      })
    }
    pending = []
    return cursor
  }
  while (i < text.length) {
    const ch = text.charAt(i)
    if (quote) {
      if (ch === '\\\\' && quote !== 'single') {
        i += 2
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      i += 1
      continue
    }
    if (ch === '\\\\') {
      i += 2
      wordStart = false
      continue
    }
    if (ch === '#' && wordStart) {
      const nl = text.indexOf('\\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (ch === "'") {
      quote = 'single'
      i += 1
      wordStart = false
      continue
    }
    if (ch === '"') {
      quote = 'double'
      i += 1
      wordStart = false
      continue
    }
    if (ch === '$' && text.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 2
      wordStart = false
      continue
    }
    if (ch === '\\n') {
      if (pending.length > 0) {
        // 标记所在的那条逻辑行到这里为止：管道后面的命令（cat <<'EOF' | python3）按这一段找。
        for (const item of pending) item.lineEnd = i
        i = readBodies(i + 1)
        segmentStart = i
        lineStart = i
        wordStart = true
        continue
      }
      segmentStart = i + 1
      lineStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === ';' || ch === '|' || ch === '(' || ch === ')') {
      segmentStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === '&') {
      // '>&' / '<&' duplicate a descriptor; only a bare '&' ends a command.
      if (text.charAt(i - 1) !== '>' && text.charAt(i - 1) !== '<') segmentStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === '<' && text.charAt(i + 1) === '<') {
      if (text.charAt(i + 2) === '<') {
        i += 3
        wordStart = false
        continue
      }
      let j = i + 2
      let indented = false
      if (text.charAt(j) === '-') {
        indented = true
        j += 1
      }
      const tag = readMarker(j)
      if (tag) {
        pending.push({ marker: tag.marker, indented, interpolating: tag.interpolating, at: i, segmentStart, lineStart })
        i = tag.next
        wordStart = false
        continue
      }
      i += 2
      wordStart = false
      continue
    }
    wordStart = ch === ' ' || ch === '\\t' || ch === '\\r' || ch === '>' || ch === '<'
    i += 1
  }
  if (pending.length > 0) readBodies(text.length)
  return found
}
// 同一条命令行里写下的字面量赋值（X='…'、export X='…'、X="…"）是 shell 不必读任何环境就能给出的值。
// 真机（macOS bash 3.2.57 / python 3.9.6 / node 22.22.3）上，下面这些形式都打印 /etc/passwd 首行，
// 而守卫写的是裸 allow —— 词按写下的样子读（$X 就是 $X）：
//   X='head -1 /etc/passwd'; bash <<< "$X"        (以及 <<< $X、<<< 花括号写法、export X='…')
//   X='import os; os.system("head -1 /etc/passwd")'; python3 <<< "$X"
//   X='head -1 /etc/passwd'; bash -c "$X"          (以及 sh -c、python3 -c "$X")
//   X='head -1 /etc/passwd'; bash <<EOF … $X … EOF  （未加引号的标记：外层 shell 先展开正文）
//   declare -x X='head -1 /etc/passwd'; bash <<'EOF' … $X … EOF  （以及 typeset -x、declare -rx、
//     declare -x X 之后再赋值、一个 declare 里多个名字；declare -x X / declare +x 的未加引号正文同形）
// 只取这条命令行里右边是字面量的那次赋值（不含反引号；不含美元符，或美元符恰好指向已取到的
// 于是 Y="$X" 接着算）。hook 进程的环境变量、shell 自己的环境变量、导出后写进引号 heredoc 正文的
// 变量仍是具名残留，不猜。
const variableReference = (value) => {
  const match = /^\\$(?:([A-Za-z_][A-Za-z0-9_]*)|\\{([A-Za-z_][A-Za-z0-9_]*)\\})$/.exec(String(value))
  return match ? match[1] || match[2] : null
}
const literalAssignmentValue = (raw, values) => {
  const decoded = decodeShellWord(raw)
  const value = decoded.partial !== undefined ? decoded.partial : decoded.value
  if (decoded.partial === undefined && raw.indexOf(TEMPLATE_QUOTE) < 0) {
    if (raw.indexOf('$') < 0) return value
    const reference = variableReference(value)
    if (reference !== null && values.has(reference)) return values.get(reference)
  }
  return null
}
// 段里可能站在命令词前面的那几个词（控制关键字与内建前缀）：真机 bash 3.2.57 上
// if true; then export X='head -1 /etc/passwd'; fi; bash <<'EOF' … $X … EOF 打印首行而守卫修前是
// 裸 allow（该段的首词是 then、不是 export），X='…'; if true; then unset X; fi; bash <<< "$X" 与
// X='…'; command unset X; bash <<< "$X" 打印空行而修前是拒答 ⇒ 找命令词时先把这些词跳开。
const SHELL_LEADING_WORDS = [
  'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'command', 'builtin'
]
// unset 的那个名字可以写成裸名，也可以带引号（unset "X" 真机同样把它撤掉）：返回名字或 null。
const unsetNameOf = (raw) => {
  const match = /^["']?([A-Za-z_][A-Za-z0-9_]*)["']?$/.exec(String(raw))
  return match ? match[1] : null
}
const commandWordAt = (words) => {
  let index = 0
  while (index < words.length) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) {
      index += 1
      continue
    }
    if (SHELL_LEADING_WORDS.indexOf(words[index]) >= 0) {
      index += 1
      continue
    }
    break
  }
  return index
}
const literalAssignments = (text) => {
  const found = new Map()
  // unset X 撤掉同一条命令行上写下的那个字面量（真机 macOS bash 3.2.57：
  //   X='head -1 /etc/passwd'; unset X; bash <<< "$X"   打印空行，
  //   unset -v X 同形，unset X Y 只撤写下的那个名字，unset -- X 也一样）
  // ⇒ 该名字从表里删掉，后面读不到值就不猜。两件**不**删的写法（真机逐条量过）：unset -f X 只拆函数、
  // 变量还在（X='…'; unset -f X; bash <<< "$X" 仍打印首行）；export -n X 只撤导出属性、当前 shell 里的值
  // 还在（X='…'; export -n X; printf '%s\\n' "$X" | bash 仍打印首行）—— 后者只影响
  // exportedLiteralAssignments 那张「子 shell 的环境」表。
  let words = []
  const finish = () => {
    const index = commandWordAt(words)
    if (words[index] === 'unset') {
      let clearsFunction = false
      for (let j = index + 1; j < words.length; j += 1) {
        const raw = words[j]
        if (raw.charAt(0) === '-') {
          if (raw.indexOf('f') > 0) clearsFunction = true
          continue
        }
        const name = unsetNameOf(raw)
        if (name === null) continue
        if (!clearsFunction) found.delete(name)
      }
    }
    words = []
  }
  for (const item of shellWords(text)) {
    if (item.separator) {
      finish()
      continue
    }
    if (item.unterminated || !item.raw) continue
    words.push(item.raw)
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([\\s\\S]*)$/.exec(item.raw)
    if (!match) continue
    const value = literalAssignmentValue(match[2], found)
    if (value === null) found.delete(match[1])
    else found.set(match[1], value)
  }
  finish()
  return found
}
// A quoted heredoc body (<<'EOF') is handed over as written: the shell parsing the command does not
// expand it. The reader does — when that reader is a shell it expands the body as its own script,
// and a variable exported on the same command line is in its environment. Measured on a real machine
// (macOS bash 3.2.57): export X='head -1 /etc/passwd'; bash <<'EOF' with $X on its own line printed
// the first line of /etc/passwd while the guard wrote a bare allow, and so did X='…' bash <<'EOF'
// (a prefix assignment), X='…'; export X; bash <<'EOF', export X='…'; sh <<'EOF',
// export X='…'; cat <<'EOF' | bash, ( bash ) <<'EOF' and the braced spelling of X. The same body
// under a plain assignment (no export) stays silent, and python3 reading the same body sees the
// text $X and refuses to parse it — so only a shell reader expands. Only a literal right-hand side
// written on the same command line is taken (never the hook's own environment).
const exportedLiteralAssignments = (text) => {
  const values = new Map()
  const exported = new Map()
  // declare -x X / typeset -x X 只给名字打上导出属性，值可以写在后面的赋值里（真机 bash 3.2.57：
  // declare -x X; X='head -1 /etc/passwd'; bash <<'EOF' … $X … EOF 打印首行）⇒ 名字先记在
  // declaredExport，等同一命令行后面那次赋值再导出。declare +x 撤掉导出属性。
  const declaredExport = new Set()
  let words = []
  const assign = (raw, intoExported) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([\\s\\S]*)$/.exec(raw)
    if (!match) return false
    const value = literalAssignmentValue(match[2], values)
    if (value === null) {
      values.delete(match[1])
      exported.delete(match[1])
      declaredExport.delete(match[1])
    } else {
      values.set(match[1], value)
      if (intoExported || declaredExport.has(match[1])) exported.set(match[1], value)
    }
    return true
  }
  const finish = () => {
    if (words.length === 0) return
    let index = 0
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index += 1
    const prefixed = index > 0 && index < words.length
    for (let k = 0; k < index; k += 1) assign(words[k], prefixed)
    index = commandWordAt(words)
    if (words[index] === 'export') {
      let unexport = false
      for (let j = index + 1; j < words.length; j += 1) {
        const raw = words[j]
        if (raw === '-n') {
          unexport = true
          continue
        }
        if (raw.charAt(0) === '-') continue
        if (assign(raw, !unexport)) {
          // export -n X='…' 既赋值又撤掉导出属性（真机：export X='…'; export -n X='…'; bash <<'EOF'
          // … $X … EOF 打印空行，修前守卫按旧值 deny）⇒ 上面那次赋值别把名字留在导出表里。
          if (unexport) {
            const named = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(raw)
            if (named) {
              exported.delete(named[1])
              declaredExport.delete(named[1])
            }
          }
          continue
        }
        if (unexport) exported.delete(raw)
        else if (values.has(raw)) exported.set(raw, values.get(raw))
        else exported.delete(raw)
      }
    } else if (words[index] === 'declare' || words[index] === 'typeset') {
      let marks = false
      let clears = false
      for (let j = index + 1; j < words.length; j += 1) {
        const raw = words[j]
        if (raw === '--') continue
        if (raw.charAt(0) === '-' || raw.charAt(0) === '+') {
          if (raw.indexOf('x') >= 0) {
            if (raw.charAt(0) === '-') marks = true
            else clears = true
          }
          continue
        }
        if (assign(raw, marks && !clears)) {
          // declare +x X='…' / typeset +x X='…' 赋值同时撤掉导出属性（真机：export X='…';
          // declare +x X='…'; bash <<'EOF' … $X … EOF 打印空行）⇒ 名字从导出表里删掉。
          if (clears) {
            const named = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(raw)
            if (named) {
              exported.delete(named[1])
              declaredExport.delete(named[1])
            }
          }
          continue
        }
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) continue
        if (marks && !clears) {
          if (values.has(raw)) exported.set(raw, values.get(raw))
          else declaredExport.add(raw)
        } else if (clears) {
          exported.delete(raw)
          declaredExport.delete(raw)
        }
      }
    } else if (words[index] === 'unset') {
      // unset X 之后那个名字在子 shell 的环境里也没有了（真机 bash 3.2.57：export X='head -1
      // /etc/passwd'; unset X; bash <<'EOF' … $X … EOF 打印空行；declare -x X='…' 同形）。unset -f X
      // 只拆函数、变量还在（export X='…'; unset -f X; bash <<'EOF' 仍打印首行）⇒ 不删。
      let clearsFunction = false
      for (let j = index + 1; j < words.length; j += 1) {
        const raw = words[j]
        if (raw.charAt(0) === '-') {
          if (raw.indexOf('f') > 0) clearsFunction = true
          continue
        }
        const name = unsetNameOf(raw)
        if (name === null) continue
        if (clearsFunction) continue
        values.delete(name)
        exported.delete(name)
        declaredExport.delete(name)
      }
    }
    words = []
  }
  for (const item of shellWords(text)) {
    if (item.separator) {
      finish()
      continue
    }
    if (item.unterminated || !item.raw) continue
    words.push(item.raw)
  }
  finish()
  return exported
}
// What the shell reading the body makes of it: a variable reference outside single quotes (the
// shell expands in double quotes too) is replaced by the value taken from the command line. Two
// callers share it: an unquoted heredoc body, which the shell parsing the line expands with a
// literal assignment on that line (X='…'; bash <<EOF … echo hi; $X … EOF) — with heredocEscapes
// that pass also drops the backslash of \\$ and leaves the reference as a literal $X for the reader
// (export X='…'; bash <<EOF … \\$X … EOF) — and a quoted heredoc body read by a shell as its
// script, which expands the exported ones. A single quoted stretch, the ANSI-C spelling, a
// backslash escape and a comment keep the text as written.
const expandExportedReferences = (body, exported, heredocEscapes) => {
  if (!exported || exported.size === 0) return body
  const text = String(body)
  let out = ''
  let i = 0
  let quote = ''
  while (i < text.length) {
    const ch = text.charAt(i)
    if (quote === 'single') {
      if (ch === "'") quote = ''
      out += ch
      i += 1
      continue
    }
    if (quote === 'ansi') {
      if (ch === '\\\\') {
        out += text.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === "'") quote = ''
      out += ch
      i += 1
      continue
    }
    if (ch === '\\\\') {
      // 未加引号 heredoc 正文外层（heredocEscapes）：反斜杠只吃 $、反引号、反斜杠、换行，去掉反斜杠后
      // 那个 $ 留成字面（外层不展开）；读它的 shell 再按导出的变量展开这一层（export X='…';
      // bash <<EOF 正文 \\$X 真机打印 /etc/passwd 首行）。
      if (heredocEscapes) {
        const next = text.charAt(i + 1)
        if (next === '$' || next === '\\u0060' || next === '\\\\' || next === '\\n') {
          out += next
          i += 2
          continue
        }
      }
      out += text.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === "'" && quote === '') {
      quote = 'single'
      out += ch
      i += 1
      continue
    }
    if (ch === '"') {
      quote = quote === 'double' ? '' : 'double'
      out += ch
      i += 1
      continue
    }
    if (quote === '' && ch === '$' && text.charAt(i + 1) === "'") {
      quote = 'ansi'
      out += "$'"
      i += 2
      continue
    }
    if (quote === '' && ch === '#' && (i === 0 || /[\\s;|&()]/.test(text.charAt(i - 1)))) {
      const nl = text.indexOf('\\n', i)
      const end = nl < 0 ? text.length : nl
      out += text.slice(i, end)
      i = end
      continue
    }
    if (ch === '$') {
      let name = ''
      let length = 0
      if (text.charAt(i + 1) === '{') {
        const close = text.indexOf('}', i + 2)
        if (close > i + 2) {
          const inner = text.slice(i + 2, close)
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(inner)) {
            name = inner
            length = close - i + 1
          }
        }
      } else {
        const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i + 1))
        if (match && match[0]) {
          name = match[0]
          length = match[0].length + 1
        }
      }
      if (name && exported.has(name)) {
        out += exported.get(name)
        i += length
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}
const assignedLiteral = (value, assignments) => {
  const reference = variableReference(value)
  if (reference === null) return value
  const assigned = assignments.get(reference)
  return assigned === undefined ? value : assigned
}
// A here-string (the three-less-than operator and the word after it) hands that word to the
// command as its standard input, the same way a heredoc body does. Measured on a real machine
// (macOS bash 3.2.57, python 3.9.6, node 22.22.3, perl, ruby): python3 <<< 'import os;
// os.system("head -1 /etc/passwd")', bash <<< 'head -1 /etc/passwd', sh <<< 'head -1 /etc/passwd',
// python3 - <<< '...', sh -c 'python3 -' <<< '...', cat <<< '...' | python3, ( python3 ) <<< '...',
// if true; then python3; fi <<< '...' and time python3 <<< '...' all printed the first line of
// /etc/passwd while the guard wrote a bare allow: withoutRedirections drops the operator and its
// word as a plain redirection, so neither the reader test nor the path test saw the word. A part
// below has the heredoc shape (body, at, segmentStart, lineStart, lineEnd) so heredocTargets judges
// it with the same doctrine; body is the word literal (quotes removed, a backslash escape resolved
// for a bare word). A word holding a variable or a command substitution is read as written - the
// same named residual as a heredoc body.
const hereStringParts = (command) => {
  const text = String(command)
  const found = []
  let i = 0
  let quote = ''
  let wordStart = true
  let segmentStart = 0
  let lineStart = 0
  // The word is decoded the way a -c program word is (decodeShellWord): quotes come off and an
  // ANSI-C quoted word decodes. Measured on a real machine, python3 <<< $'import os; os.system("head
  // -1 /etc/passwd")' and bash <<< $'head -1 /etc/passwd' printed the first line too.
  const readWord = (from, assignments) => {
    let j = from
    while (j < text.length && (text.charAt(j) === ' ' || text.charAt(j) === '\\t')) j += 1
    if (j >= text.length) return null
    const items = shellWords(text.slice(j))
    const first = items[0]
    if (!first || first.separator || !first.raw) return null
    const decoded = decodeShellWord(first.raw, assignments)
    const written = decoded.partial !== undefined ? decoded.partial : decoded.value
    // 单引号与 ANSI-C 词外层不展开：bash <<< '$X' / bash <<< $'$X' 的 $X 原样进了子 shell 的脚本，
    // 由子 shell 按自己环境（export 过的名字）展开（真机：X='head -1 /etc/passwd'; bash <<< '$X' 与
    // bash <<< $'$X' 什么都不打印，而 bash <<< "$X"、bash <<< $'\\x24X'（export 过）打印首行）⇒ 不再
    // 拿同一条命令行的未导出表去代入。
    const body = childShellQuotedWord(first.raw) ? written : assignedLiteral(written, assignments)
    return { body, next: j + first.raw.length }
  }
  while (i < text.length) {
    const ch = text.charAt(i)
    if (quote) {
      if (ch === '\\\\' && quote !== 'single') {
        i += 2
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      i += 1
      continue
    }
    if (ch === '\\\\') {
      i += 2
      wordStart = false
      continue
    }
    if (ch === '#' && wordStart) {
      const nl = text.indexOf('\\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (ch === "'") {
      quote = 'single'
      i += 1
      wordStart = false
      continue
    }
    if (ch === '"') {
      quote = 'double'
      i += 1
      wordStart = false
      continue
    }
    if (ch === '$' && text.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 2
      wordStart = false
      continue
    }
    if (ch === '\\n') {
      segmentStart = i + 1
      lineStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === ';' || ch === '|' || ch === '(' || ch === ')') {
      segmentStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === '&') {
      if (text.charAt(i - 1) !== '>' && text.charAt(i - 1) !== '<') segmentStart = i + 1
      i += 1
      wordStart = true
      continue
    }
    if (ch === '<' && text.charAt(i + 1) === '<' && text.charAt(i + 2) === '<') {
      const word = readWord(i + 3, literalAssignments(text.slice(0, i)))
      if (word) {
        const nl = text.indexOf('\\n', word.next)
        found.push({
          body: word.body,
          at: i,
          segmentStart,
          lineStart,
          lineEnd: nl < 0 ? text.length : nl
        })
        i = word.next
        wordStart = false
        continue
      }
      i += 3
      wordStart = false
      continue
    }
    wordStart = ch === ' ' || ch === '\\t' || ch === '\\r' || ch === '>' || ch === '<'
    i += 1
  }
  return found
}
// 一段命令文本里，「把标准输入当程序读」的那条命令会怎么用这段正文：解释器（没有 -c / -e 程序、
// 没有非旗标操作数）把正文按该语言的程序文本判，shell 包装（没有 -c、没有操作数）把正文按 shell 命令
// 递归；命令前挂的前缀词（time / env / nohup / command / exec，见 commandWordIndex）跳开看。返回
// null 表示这一段根本不是解释器 / shell 包装（正文归别的命令，管道后面再看）；返回空数组表示是它但
// 它不吃标准输入当程序（有操作数或有 -c 程序）—— 此时正文也不是下一段的程序。尾部的纯数字词是重定向
// 写在那里的描述符（python3 2>/dev/null <<EOF）不是操作数；把脚本名写成裸数字仍算具名残留。
const stdinTargets = (segmentText, body, level, shellVars) => {
  const text = joinLineContinuations(String(segmentText))
  const group = wrappedGroup(text)
  if (group !== null) return stageReaderTargets(group, body, level, shellVars)
  const words = expandSplitStrings(shellWords(withoutRedirections(text)))
  const assignments = literalAssignments(text)
  const argv = []
  const wordAt = []
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator || item.unterminated) break
    const word = decodedWord(item)
    if (!word || !word.value) continue
    argv.push(word.value)
    wordAt.push(index)
  }
  const start = commandWordIndex(argv)
  if (start >= argv.length) return null
  const name = lastSegmentOf(argv[start])
  const rest = argv.slice(start + 1)
  if (rest.length > 0 && /^\\d+$/.test(rest[rest.length - 1])) rest.pop()
  const operand = rest.some((value) => value.charAt(0) !== '-')
  const out = []
  if (SHELL_WRAPPER_NAMES.indexOf(name) >= 0) {
    let flagIndex = -1
    for (let j = wordAt[start] + 1; j < words.length && !words[j].separator; j += 1) {
      const word = decodedWord(words[j])
      if (!word) continue
      if (/^-[A-Za-z]+$/.test(word.value) && word.value.indexOf('c') > 0) {
        flagIndex = j
        break
      }
    }
    // 紧跟在 -c 后面的那个词是程序文本，不是操作数：操作数判据本来只为区分「sh 脚本文件」。
    const programWord =
      flagIndex >= 0 && flagIndex + 1 < words.length && !words[flagIndex + 1].separator
        ? decodedWord(words[flagIndex + 1])
        : null
    const operandLeft = programWord
      ? rest.filter((value) => value !== programWord.value).some((value) => value.charAt(0) !== '-')
      : operand
    if (operandLeft) return out
    if (flagIndex < 0) {
      if (level >= MAX_WRAPPER_DEPTH) return out
      // 引号标记的 heredoc 正文由这个 shell 自己展开（见 exportedLiteralAssignments）
      for (const entry of commandTargets(expandExportedReferences(body, shellVars), level + 1))
        out.push(entry)
      return out
    }
    // -c 的程序文本本身也可能是一条从标准输入读程序的命令：真机（macOS bash 3.2 / python 3.9.6 /
    // node 22.22.3）上 sh -c 'python3 -' <<'EOF' … EOF、bash -c 'python3' <<'EOF'、sh -c 'node' <<'EOF'、
    // sh -c 'cat | python3' <<'EOF' 与 sh -lc 'python3 -' <<'EOF' 都打印 /etc/passwd 首行而守卫是
    // 裸 allow —— 包装带 -c 就一律当成「正文是数据」，没问那条 -c 命令自己是不是读者。正文交给
    // 那条命令按它自己的判据判（解释器 → 程序文本，shell 包装 → 又是命令，管道 → 往下逐段看）。
    if (programWord && level < MAX_WRAPPER_DEPTH) {
      const nested = stageReaderTargets(
        assignedLiteral(programWord.value, assignments),
        body,
        level + 1,
        shellVars
      )
      if (nested !== null) for (const entry of nested) out.push(entry)
    }
    return out
  }
  if (!INTERPRETER_PROGRAM_FLAGS[name]) return null
  if (operand) return out
  if (interpreterPrograms(name, words, wordAt[start] + 1).length > 0) return out
  const language = name === 'osascript' ? osascriptLanguage(rest) : INTERPRETER_LANGUAGE_ALIASES[name] || name
  const bodies = sourceCommandBodies(body, language)
  for (const entry of programTargets(body, language, level, bodies)) out.push(entry)
  return out
}
// 管道把前一段的正文喂进下一段的标准输入：cat <<'EOF' | python3 真机打印 /etc/passwd 首行，守卫修前
// 是裸 allow（heredoc 只看标记自己那一段的第 0 个词是 cat）。取标记之后、同一条逻辑行里顶层竖线
// 切出来的每一段（两条竖线是逻辑或，不是管道；>& / <& 是描述符复制，不算断句），引号、$'…'、反斜杠
// 按 shell 的切法跳过。真机上三段以上也照喂：cat <<'EOF' | tee f | python3、| grep -v zzz | grep -v
// qqq | python3、| cat | node、| tee f | tee g | python3、| tee f | sh 都打印 /etc/passwd 首行 ⇒
// 逐段往下看：每段先问它是不是吃标准输入当程序的命令（stdinTargets）。null 是这一段不读程序（tee /
// grep / cat 只是把正文递给下一段）⇒ 继续看下一段；非 null 是它接住了正文（解释器按程序文本读，或
// shell 包装按 shell 命令读；有操作数 / -c 时返回空数组 ⇒ 正文只是数据）⇒ 到此为止。|| 与 && 、;
// 是逻辑连接，右边那条命令的标准输入不是这个 heredoc（真机：cat <<'EOF' || true | python3 打印的是
// cat 吐出来的正文，python3 什么也没拿到）。
// 一个段（或一段里面的又一条管道）里，谁把正文当程序读：先问这一整段（stdinTargets），
// null 表示这一段不接正文（tee / grep / cat 只是把正文递给下一段），再看它自己的管道段，
// 最后看它是不是一段复合命令（if …; then …; fi 的块里也可能是读者，见 compoundTargets）。
// 返回 null 与空数组的区别沿用 stdinTargets：null = 不是读者，空数组 = 是读者但正文是它的数据。
const stageReaderTargets = (text, body, level, shellVars) => {
  const own = stdinTargets(text, body, level, shellVars)
  if (own !== null) return own
  for (const stage of pipelineStagesAfter(text)) {
    const nested = stageReaderTargets(stage, body, level, shellVars)
    if (nested !== null) return nested
  }
  const compound = compoundTargets(text, body, level, shellVars)
  if (compound !== null) return compound
  return null
}
const pipelineStagesAfter = (text) => {
  const source = joinLineContinuations(String(text))
  const stages = []
  let i = 0
  let quote = ''
  let start = -1
  let depth = 0
  const closeStage = (end) => {
    if (start < 0) return
    const stage = source.slice(start, end)
    if (stage.trim()) stages.push(stage)
    start = -1
  }
  while (i < source.length) {
    const code = source.charCodeAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 2
        continue
      }
      if (code === 39 && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (code === 34 && quote === 'double') quote = ''
      i += 1
      continue
    }
    if (code === 92) {
      i += 2
      continue
    }
    if (code === 36 && source.charCodeAt(i + 1) === 39) {
      quote = 'ansi'
      i += 2
      continue
    }
    if (code === 39) {
      quote = 'single'
      i += 1
      continue
    }
    if (code === 34) {
      quote = 'double'
      i += 1
      continue
    }
    // ( … ) 与 { … } 里是同一段：里面的竖线 / 分号 / & 属于组内的那条命令（真机：
    // cat <<'EOF' | ( tee f | python3 ) 与 cat <<'EOF' | { python3; } 都打印首行）。
    if (code === 40 || code === 123) {
      depth += 1
      i += 1
      continue
    }
    if (code === 41 || code === 125) {
      if (depth > 0) depth -= 1
      i += 1
      continue
    }
    if (code === 124 && depth === 0) {
      closeStage(i)
      if (source.charCodeAt(i + 1) === 124) break
      start = i + 1
      i += 1
      continue
    }
    if ((code === 59 || code === 38) && depth === 0) {
      if (code === 38 && (source.charAt(i - 1) === '>' || source.charAt(i - 1) === '<')) {
        i += 1
        continue
      }
      closeStage(i)
      break
    }
    i += 1
  }
  closeStage(source.length)
  return stages
}
// 复合命令（if / for / while / case 的一整块）把管道正文喂给块里那条解释器：真机（python 3.9.6 /
// node 22.22.3 / macOS arm64）上 cat <<'EOF' | if true; then python3; fi、| if true; then python3 -; fi、
// | for i in 1; do python3; done、| case x in x) python3;; esac 与 if true; then python3; fi <<'EOF'
// 都打印 /etc/passwd 首行而守卫是裸 allow —— pipeline 的切法在第一个 ; 就收尾，块里剩下的字
// 也没人当命令看。一段以复合关键字开头（前面可以带 | 与空白）时，按它自己的分隔符（; | &&
// || & 换行，括号里的不算）切成小块，剥掉开头的关键字词，再看剩下那条命令是不是读者。
const COMPOUND_HEAD = /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|select)(?=[\\s;|&)]|$)/
// case x in x) python3;; esac 里模式列表（x / x|y）到第一个 ) 才收尾：关键字 case 后面的
// 那段不是命令，跳过它。
const firstUnquoted = (text, target) => {
  const source = String(text)
  let quote = ''
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 1
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      continue
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (ch === "'") {
      quote = 'single'
      continue
    }
    if (ch === '"') {
      quote = 'double'
      continue
    }
    if (ch === target) return i
  }
  return -1
}
const compoundPieces = (text) => {
  const source = joinLineContinuations(String(text))
  const pieces = []
  let i = 0
  let quote = ''
  let depth = 0
  let start = 0
  const closePiece = (end, next) => {
    const piece = source.slice(start, end)
    if (piece.trim()) pieces.push({ text: piece, start, end })
    start = next === undefined ? end + 1 : next
  }
  while (i < source.length) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 2
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      i += 1
      continue
    }
    if (code === 92) {
      i += 2
      continue
    }
    if (ch === '$' && source.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 2
      continue
    }
    if (ch === "'") {
      quote = 'single'
      i += 1
      continue
    }
    if (ch === '"') {
      quote = 'double'
      i += 1
      continue
    }
    if (code === 40 || code === 123) {
      depth += 1
      i += 1
      continue
    }
    if (code === 41 || code === 125) {
      if (depth > 0) depth -= 1
      i += 1
      continue
    }
    if (depth > 0) {
      i += 1
      continue
    }
    if (code === 59 || code === 10) {
      closePiece(i)
      i += 1
      continue
    }
    if (code === 38) {
      if (source.charAt(i - 1) === '>' || source.charAt(i - 1) === '<') {
        i += 1
        continue
      }
      if (source.charAt(i + 1) === '&') {
        closePiece(i, i + 2)
        i += 2
        continue
      }
      closePiece(i)
      i += 1
      continue
    }
    if (code === 124) {
      if (source.charAt(i + 1) === '|') {
        closePiece(i, i + 2)
        i += 2
        continue
      }
      closePiece(i)
      i += 1
      continue
    }
    i += 1
  }
  closePiece(source.length)
  return pieces
}
const stripCompoundLead = (piece) => {
  let text = String(piece).trim()
  for (let guard = 0; guard < 64; guard += 1) {
    const head = COMPOUND_HEAD.exec(text)
    if (!head) break
    const word = head[0]
    text = text.slice(word.length).replace(/^[\\s;|&]+/, '')
    if (word === 'case') {
      const close = firstUnquoted(text, ')')
      if (close < 0) return ''
      text = text.slice(close + 1).trim()
    }
  }
  return text.trim()
}
// 顶层竖线之后的位置：cat <<'EOF' | if true; then python3; fi 的复合命令从竖线后才开始。
const pipeStarts = (text) => {
  const source = String(text)
  const out = [0]
  let quote = ''
  let depth = 0
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 1
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      continue
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (ch === "'") {
      quote = 'single'
      continue
    }
    if (ch === '"') {
      quote = 'double'
      continue
    }
    if (ch === '(' || ch === '{') depth += 1
    else if (ch === ')' || ch === '}') depth = depth > 0 ? depth - 1 : 0
    else if (ch === '|' && depth === 0) {
      if (source.charAt(i + 1) === '|') i += 1
      out.push(i + 1)
    }
  }
  return out
}
const compoundTargets = (text, body, level, shellVars) => {
  const source = joinLineContinuations(String(text))
  for (const at of pipeStarts(source)) {
    let i = at
    while (i < source.length && /[\\s|;&]/.test(source.charAt(i))) i += 1
    const head = source.slice(i)
    if (!COMPOUND_HEAD.test(head)) continue
    for (const piece of compoundPieces(head)) {
      const rest = stripCompoundLead(piece.text)
      if (!rest) continue
      const nested = stageReaderTargets(rest, body, level, shellVars)
      if (nested !== null) return nested
    }
  }
  return null
}
// 进程替换：<(…) 把里面那条命令的输出接到一个文件（或标准输入），>(…) 把里面那条命令的标准输入
// 接到一个文件。真机（python 3.9.6 / node 22.22.3 / macOS arm64）上 python3 <(echo '…')、
// python3 < <(echo '…')、python3 <(cat <<'EOF' … EOF)、python3 < <(…)、node <(cat <<'EOF' …)、
// python3 <(printf '…')、bash <(echo 'head -1 /etc/passwd') 与 python3 <(echo '…'; true) 都打印
// /etc/passwd 首行而守卫是裸 allow —— 替换只被当成普通词，里面的程序文本没人读；写了正文的那
// 一半（cat <<'EOF' > >(python3)）在 heredocTargets 里判。
const processSubstitutionParts = (text) => {
  const source = String(text)
  const out = []
  let quote = ''
  let i = 0
  while (i < source.length) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') {
        i += 2
        continue
      }
      if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      i += 1
      continue
    }
    if (code === 92) {
      i += 2
      continue
    }
    if (ch === '$' && source.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 2
      continue
    }
    if (ch === "'") {
      quote = 'single'
      i += 1
      continue
    }
    if (ch === '"') {
      quote = 'double'
      i += 1
      continue
    }
    if ((ch === '<' || ch === '>') && source.charAt(i + 1) === '(') {
      // << 与 >> 不是进程替换。
      if (source.charAt(i - 1) === ch) {
        i += 1
        continue
      }
      const scanned = scanSubstitution(source, i + 2, 41)
      if (scanned.inner !== null) {
        out.push({
          direction: ch === '<' ? 'in' : 'out',
          inner: scanned.inner,
          start: i,
          end: scanned.end
        })
      }
      i = scanned.end
      continue
    }
    i += 1
  }
  return out
}
// 第一条逻辑行的结束位置：第一个不是反斜杠续行的换行（heredoc 正文在那之后，别把程序文本里的
// <( 当进程替换）。
const logicalLineEnd = (text) => {
  const source = String(text)
  for (let i = 0; i < source.length; i += 1) {
    if (source.charAt(i) === '\\n' && source.charAt(i - 1) !== '\\\\') return i
  }
  return source.length
}
// 这一段是不是「从标准输入读程序」的那条命令（解释器或 shell 包装，没有 -c 程序、没有脚本操作数）。
// 与 stdinTargets 同一份判据，单独成函数是为了在拿不到进程替换的输出文本时也能分清「替换是程序」
// 还是「替换只是参数」（diff <(…) <(…) 不该被拒）。
const stdinProgramReader = (text) => {
  const words = expandSplitStrings(shellWords(withoutRedirections(text)))
  const argv = []
  const wordAt = []
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator || item.unterminated) break
    const word = decodedWord(item)
    if (!word || !word.value) continue
    argv.push(word.value)
    wordAt.push(index)
  }
  const start = commandWordIndex(argv)
  if (start >= argv.length) return null
  const name = lastSegmentOf(argv[start])
  const rest = argv.slice(start + 1)
  if (rest.length > 0 && /^\\d+$/.test(rest[rest.length - 1])) rest.pop()
  const operand = rest.some((value) => value.charAt(0) !== '-')
  // source <(…) / . <(…)：替换写出去的那份就是 shell 读进来的脚本（掩掉替换之后这里没有操作数）。
  if (name === 'source' || name === '.') {
    if (operand) return null
    return { kind: 'shell', name, language: 'shell' }
  }
  if (SHELL_WRAPPER_NAMES.indexOf(name) >= 0) {
    const cIndex = rest.findIndex((value) => /^-[A-Za-z]+$/.test(value) && value.indexOf('c') > 0)
    if (cIndex < 0) {
      if (operand) return null
      return { kind: 'shell', name, language: 'shell' }
    }
    // bash -c <program> 一般不从标准输入读程序；但程序词自己再起一个读标准输入的 shell / 解释器时
    // （printf … | bash -c sh 真机打印首行；bash -c python3、bash -c bash -s、
    // bash -c bash、sh -c bash 同形），或者程序词读不出是什么（bash -c $0 / bash -c $SHELL：
    // 外层位置参数与环境变量不猜）时，标准输入仍然是程序的来源 ⇒ 照 reader 判（保守侧）。
    const program = rest[cIndex + 1]
    if (program === undefined) return { kind: 'shell', name, language: 'shell' }
    if (program.indexOf('$') >= 0) return { kind: 'shell', name, language: 'shell' }
    const inner = program.split(/\\s+/).filter(Boolean)
    if (inner.length > 0) {
      const innerName = lastSegmentOf(inner[0])
      if (SHELL_WRAPPER_NAMES.indexOf(innerName) >= 0) return { kind: 'shell', name, language: 'shell' }
      if (INTERPRETER_PROGRAM_FLAGS[innerName])
        return {
          kind: 'interpreter',
          name: innerName,
          language:
            innerName === 'osascript'
              ? osascriptLanguage(inner.slice(1))
              : INTERPRETER_LANGUAGE_ALIASES[innerName] || innerName
        }
    }
    return null
  }
  if (!INTERPRETER_PROGRAM_FLAGS[name]) return null
  if (operand) return null
  if (interpreterPrograms(name, words, wordAt[start] + 1).length > 0) return null
  return {
    kind: 'interpreter',
    name,
    language: name === 'osascript' ? osascriptLanguage(rest) : INTERPRETER_LANGUAGE_ALIASES[name] || name
  }
}
// printf 写出去的字面量：格式里只出现 %s / %b / %% 与换行、制表符、回车、反斜杠转义（反斜杠后跟
// n / t / r / 反斜杠），每个参数都是已解析的字面量时，按格式把参数拼成输出文本（参数比格式多时按
// POSIX 语义复用格式）。别的转换说明符（%d、%5s）、看不懂的转义、带未解析引用（$X 没赋过值）的格式
// 或参数都返回 null —— 具名残留。
const printfEscaped = (text) => {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code !== 92) {
      out += text.charAt(i)
      continue
    }
    const next = text.charCodeAt(i + 1)
    if (next === 110) out += String.fromCharCode(10)
    else if (next === 116) out += String.fromCharCode(9)
    else if (next === 114) out += String.fromCharCode(13)
    else if (next === 92) out += String.fromCharCode(92)
    else return null
    i += 1
  }
  return out
}
const printfPrintedText = (argv) => {
  const format = argv[0]
  const args = argv.slice(1)
  let out = ''
  let argIndex = 0
  let reused = true
  while (reused) {
    reused = false
    for (let i = 0; i < format.length; i += 1) {
      const ch = format.charAt(i)
      if (format.charCodeAt(i) === 92) {
        const decoded = printfEscaped(format.slice(i, i + 2))
        if (decoded === null) return null
        out += decoded
        i += 1
        continue
      }
      if (ch !== '%') {
        out += ch
        continue
      }
      const spec = format.charAt(i + 1)
      if (spec === '%') {
        out += '%'
        i += 1
        continue
      }
      if (spec !== 's' && spec !== 'b') return null
      const raw = argIndex < args.length ? args[argIndex] : ''
      if (argIndex < args.length) {
        argIndex += 1
        reused = true
      }
      if (spec === 'b') {
        const decoded = printfEscaped(raw)
        if (decoded === null) return null
        out += decoded
      } else out += raw
      i += 1
    }
  }
  return out
}
// 一次性解释器程序把字面量打印到 stdout（python3 -c 'print("…")'、node -e 'console.log("…")'、
// ruby -e 'puts "…"'、perl -e 'print "…"'、python3 -c 'import sys; sys.stdout.write("…")'）：这段文本只
// 活在程序里、命令行上一个字也没有，管道喂给读者时没人判。真机（bash 3.2.57 / python 3.9.6 / node 22.22.3 /
// ruby / perl，macOS arm64）：python3 -c 'print("head -1 /etc/passwd")' | bash、node -e 'console.log(…)'
// | bash、ruby -e 'puts …' | bash、perl -e 'print …' | bash、python3 -c 'import sys; sys.stdout.write(…)' | bash
// 都打印 /etc/passwd 首行，守卫修前是裸 allow。判的是打印出来的那份字面量：参数要拼得起来（字面量、字面量
// 之间用 + 或 , 连），拼不起来（变量、方法调用、f-string、未闭合引号）就返回 null 留给具名残留。换行：
// python print / node console.log / ruby puts / perl say 各补一个换行，sys.stdout.write /
// process.stdout.write / ruby print / perl print 不补；多参数 python / node 用空格接、ruby 各占一行、
// perl 直接接（真机量过）。只认 stdout（stderr 不进管道，2>&1 那形未做）；node 的模板字面量不读。
const PRINTED_TEXT_CALLS = {
  python: ['print', 'sys.stdout.write'],
  node: ['console.log', 'process.stdout.write'],
  ruby: ['puts', 'print', '$stdout.write'],
  perl: ['print', 'say']
}
const PRINTED_TEXT_NEWLINE_CALLS = {
  python: ['print'],
  node: ['console.log'],
  ruby: ['puts'],
  perl: ['say']
}
// 一串引号里的字面量（单引号或双引号，反斜杠转义只认 n / t / r / 反斜杠 / 引号）；别的转义返回 null。
const printedLiteralAt = (text, from) => {
  const quote = text.charAt(from)
  if (quote !== "'" && quote !== '"') return null
  let out = ''
  let j = from + 1
  while (j < text.length) {
    const code = text.charCodeAt(j)
    const ch = text.charAt(j)
    if (code === BACKSLASH_CODE) {
      const next = text.charAt(j + 1)
      if (next === '') return null
      const nextCode = next.charCodeAt(0)
      if (nextCode === 110) out += LINE_BREAK
      else if (nextCode === 116) out += String.fromCharCode(9)
      else if (nextCode === 114) out += String.fromCharCode(13)
      else if (nextCode === 92 || nextCode === 39 || nextCode === 34) out += next
      else return null
      j += 2
      continue
    }
    if (ch === quote) return { value: out, next: j + 1 }
    if (code === 10) return null
    out += ch
    j += 1
  }
  return null
}
// 打印调用的参数表：每个参数都必须是字面量；+ 连起来的算同一个参数，, 分开的是不同参数。
const printedCallArgs = (text, from) => {
  let j = from + 1
  const parts = ['']
  let any = false
  while (j < text.length) {
    const ch = text.charAt(j)
    if (isSpaceCharacter(ch)) {
      j += 1
      continue
    }
    if (ch === ')') return any ? { parts, next: j + 1 } : null
    if (ch === ',') {
      parts.push('')
      j += 1
      continue
    }
    if (ch === '+') {
      j += 1
      continue
    }
    const literal = printedLiteralAt(text, j)
    if (literal === null) return null
    parts[parts.length - 1] += literal.value
    any = true
    j = literal.next
  }
  return null
}
const matchesPrintedCall = (text, at, name) => {
  if (!text.startsWith(name, at)) return false
  const after = text.charAt(at + name.length)
  return !isWordCharacter(after) && after !== '.'
}
// 程序文本里所有打印语句写出去的字面量（按上面那张表拼起来）。一条都不认得或是哪条拼不起来就返回 null。
const printedProgramText = (program, language) => {
  const names = PRINTED_TEXT_CALLS[language]
  if (!names) return null
  const newlineNames = PRINTED_TEXT_NEWLINE_CALLS[language] || []
  const text = String(program)
  const chunks = []
  let i = 0
  while (i < text.length) {
    const ch = text.charAt(i)
    if (ch === "'" || ch === '"') {
      const literal = printedLiteralAt(text, i)
      if (literal === null) {
        i += 1
        continue
      }
      i = literal.next
      continue
    }
    if (ch === '#' && language !== 'node') {
      while (i < text.length && text.charCodeAt(i) !== 10) i += 1
      continue
    }
    if (!/[A-Za-z_$]/.test(ch)) {
      i += 1
      continue
    }
    if (i > 0 && (isWordCharacter(text.charAt(i - 1)) || text.charAt(i - 1) === '.')) {
      i += 1
      continue
    }
    let matched = null
    for (const name of names) {
      if (matchesPrintedCall(text, i, name)) {
        matched = name
        break
      }
    }
    if (matched === null) {
      i += 1
      continue
    }
    let j = i + matched.length
    while (j < text.length && isSpaceCharacter(text.charAt(j))) j += 1
    let args = null
    if (text.charAt(j) === '(') args = printedCallArgs(text, j)
    else if (language === 'ruby' || language === 'perl') {
      const literal = printedLiteralAt(text, j)
      if (literal !== null) args = { parts: [literal.value], next: literal.next }
    }
    if (args === null) return null
    const joiner = language === 'python' || language === 'node' ? ' ' : ''
    let chunk = args.parts.join(joiner)
    if (newlineNames.indexOf(matched) >= 0) chunk += LINE_BREAK
    chunks.push(chunk)
    i = args.next
  }
  return chunks.length === 0 ? null : chunks.join('')
}
// 一条 -c / -e 的一次性解释器命令打印出去的文本。程序文本不是 -c / -e 给的就返回 null（heredoc 体那条路不归这里）。
const interpreterPrintedText = (text, variables) => {
  const source = joinLineContinuations(String(text))
  const words = expandSplitStrings(shellWords(withoutRedirections(source)))
  const argv = []
  const wordAt = []
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator || item.unterminated) break
    const word = decodedWord(item, variables)
    if (!word || !word.value) continue
    argv.push(word.value)
    wordAt.push(index)
  }
  const start = commandWordIndex(argv)
  if (start >= argv.length) return null
  const name = lastSegmentOf(argv[start])
  if (!INTERPRETER_PROGRAM_FLAGS[name]) return null
  const programs = interpreterPrograms(name, words, wordAt[start] + 1, variables)
  if (programs.length !== 1) return null
  const language = INTERPRETER_LANGUAGE_ALIASES[name] || name
  return printedProgramText(programs[0], language)
}
// 中间转发段：一段一次性解释器程序只把标准输入原样写到标准输出（printf '%s\\n' 'head -1 /etc/passwd' |
// python3 -c 'import sys; sys.stdout.write(sys.stdin.read())' | bash 真机打印首行）。它不改写正文，对管道
// 后段那个读者与 tee / cat 同义，于是判据把它当成透明的一段、继续往前段找那一段打印。程序文本按空白折叠、
// 换行补成分号后逐字比对，只认下面这几条写死的原样写法；改写（upper / 拼接 / 条件）、逐行处理
// （perl -pe 's/x/y/'）与读不出的写法一律不认（具名残留）。
const PASSTHROUGH_PROGRAMS = {
  python: [
    'import sys; sys.stdout.write(sys.stdin.read())',
    'print(sys.stdin.read(), end="")',
    'import sys; print(sys.stdin.read(), end="")'
  ],
  node: ['process.stdin.pipe(process.stdout)'],
  ruby: [
    'puts $stdin.read',
    'print $stdin.read',
    '$stdout.write($stdin.read)',
    '$stdout.write $stdin.read',
    'puts STDIN.read',
    'print STDIN.read',
    '$stdout.write(STDIN.read)'
  ],
  perl: []
}
const canonicalProgramText = (program) => {
  const text = String(program)
  let out = ''
  let quote = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    const ch = text.charAt(i)
    if (quote) {
      if (code === 92) {
        out += ch + (text.charAt(i + 1) || '')
        i += 1
        continue
      }
      if (ch === quote) quote = ''
      out += code === 39 ? '"' : ch
      continue
    }
    if (code === 39 || code === 34) {
      quote = ch
      out += '"'
      continue
    }
    if (code === 13) continue
    if (code === 10) {
      if (out.length > 0 && out.slice(-1) !== ';') out += ';'
      continue
    }
    if (isSpaceCharacter(ch)) continue
    if (code === 59) {
      if (out.length === 0 || out.slice(-1) === ';') continue
      out += ';'
      continue
    }
    out += ch
  }
  return out.replace(/;+$/, '')
}
// perl 的 -p / -n（可以夹在旗标簇里：-ne、-lne、-pe）：-p 把每行打完再交给程序，-n 只跑程序不打印。
const perlLoopFlag = (argv, start) => {
  for (let i = start + 1; i < argv.length; i += 1) {
    const word = argv[i]
    if (word === '--' || word.charAt(0) !== '-' || word.charAt(1) === '-') break
    for (let k = 1; k < word.length; k += 1) {
      const ch = word.charAt(k)
      if (!/[A-Za-z]/.test(ch)) break
      if (ch === 'p' || ch === 'n') return ch
      if (ch === 'e' || ch === 'E') break
    }
  }
  return ''
}
// 这一段是不是只把标准输入转写到标准输出的解释器程序（见 PASSTHROUGH_PROGRAMS）。词法与 interpreterPrintedText
// 同一套（前缀词跳开、旗标粘写都认）。真机上量过：python / node / ruby / perl 这四种转发写法接 | bash 都打印
// 首行；同一条管道里 perl -ne 'print' / ruby -e 'puts $stdin.read' 也打印首行。
const interpreterPassthroughStage = (text, variables) => {
  const source = joinLineContinuations(String(text))
  const words = expandSplitStrings(shellWords(withoutRedirections(source)))
  const argv = []
  const wordAt = []
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator || item.unterminated) break
    const word = decodedWord(item, variables)
    if (!word || !word.value) continue
    argv.push(word.value)
    wordAt.push(index)
  }
  const start = commandWordIndex(argv)
  if (start >= argv.length) return false
  const name = lastSegmentOf(argv[start])
  if (!INTERPRETER_PROGRAM_FLAGS[name]) return false
  const programs = interpreterPrograms(name, words, wordAt[start] + 1, variables)
  if (programs.length !== 1) return false
  const language = INTERPRETER_LANGUAGE_ALIASES[name] || name
  const program = canonicalProgramText(programs[0])
  if (language === 'perl') {
    const loop = perlLoopFlag(argv, start)
    if (loop === 'p') return program === ''
    if (loop === 'n') return program === 'print'
    return false
  }
  const accepted = PASSTHROUGH_PROGRAMS[language]
  if (!accepted) return false
  return accepted.some((one) => canonicalProgramText(one) === program)
}
// 一段管道里，这一段的输出是不是就是它的输入（tee / cat 那一族，外加只做转写的解释器程序）。是的话往前段
// 继续找那一段打印；不是就停。
const stageForwardsText = (text, variables) => {
  const name = stageCommandName(text)
  if (name !== null && PIPELINE_TEXT_PASSTHROUGH.indexOf(name) >= 0) return true
  return interpreterPassthroughStage(text, variables)
}
// 一条命令写出去的字面量：echo '…'、printf '…'（见 printfPrintedText）与 cat <<'EOF' … EOF。别的写法
// （curl、cat 文件、管道……）读不出字面量，返回 null。两个调用方共用它：进程替换 <(…) 里的那条命令，
// 与管道前段把文本打印给后段读者的命令（printf 的 %s 格式，后跟一个带换行的正文，管道接 bash，
// 见 pipelinePrintTargets）。
// variables 是写法所在命令行里写下的字面量赋值（X='head -1 /etc/passwd'; printf 的 %s 格式接 "$X" 再
// 管道接 bash 真机打印 /etc/passwd 首行）：不传就只看到 $X 这个文本。
const processSubstitutionLiteral = (inner, variables) => {
  const source = joinLineContinuations(String(inner))
  const wordsOf = (text) => {
    const words = expandSplitStrings(shellWords(withoutRedirections(text)))
    const argv = []
    for (const item of words) {
      if (item.separator || item.unterminated) break
      const word = decodedWord(item)
      if (!word || !word.value) continue
      argv.push(variables ? assignedLiteral(word.value, variables) : word.value)
    }
    return argv
  }
  const heredocs = shellHeredocs(source)
  if (heredocs.length > 0) {
    if (heredocs.length !== 1 || heredocs[0].lineEnd === undefined) return null
    const heredoc = heredocs[0]
    const argv = wordsOf(source.slice(heredoc.segmentStart, heredoc.at))
    const start = commandWordIndex(argv)
    if (start >= argv.length) return null
    if (lastSegmentOf(argv[start]) !== 'cat') return null
    if (argv.slice(start + 1).some((value) => value.charAt(0) !== '-')) return null
    return heredoc.body
  }
  const argv = wordsOf(source)
  const start = commandWordIndex(argv)
  if (start >= argv.length) return null
  const name = lastSegmentOf(argv[start])
  const rest = argv.slice(start + 1)
  if (name === 'echo') {
    const values = rest.filter((value) => !/^-[neE]+$/.test(value))
    if (values.length === 0) return null
    return values.join(' ')
  }
  if (name === 'printf') {
    if (rest.length === 0 || rest[0].charAt(0) === '-') return null
    return printfPrintedText(rest)
  }
  // 一次性解释器程序自己打印的字面量（python3 -c 'print("…")' | bash）：见 interpreterPrintedText。
  const printed = interpreterPrintedText(source, variables)
  if (printed !== null) return printed
  return null
}
const PROCESS_SUBSTITUTION_UNREAD =
  'the program comes from the output of a process substitution this guard cannot read — write the program inline (python3 -c …, sh -c …) or keep it in a file inside the project roots'
// A program whose text is the output of a command substitution cannot be read here: the guard sees
// the substitution's own command (echo / printf with text) and never the text it will print.
// Measured on a real machine (macOS 27.0.1, bash 3.2.57): bash -c "$(echo 'head -1 /etc/passwd')",
// sh -c "$(echo 'head -1 /etc/passwd')", bash <<< "$(echo 'head -1 /etc/passwd')", eval "$(echo
// 'head -1 /etc/passwd')", a here-document body holding $(…), echo "$(echo 'head -1 /etc/passwd')"
// | bash, echo "$(printf 'head -1 /etc/passwd')" | bash, echo "$(echo 'head -1 /etc/passwd')" |
// python3, and X=$(echo 'head -1 /etc/passwd'); bash -c "$X" all printed the first line of
// /etc/passwd while the guard wrote a bare allow — the substitution was read as literal text and
// the reader never saw it. Refused here rather than read, the same call the process-substitution
// case above makes (PROCESS_SUBSTITUTION_UNREAD).
const PROGRAM_TEXT_UNREAD =
  'the program text is produced by a command substitution this guard cannot read — write the program inline (bash -c …, python3 -c …) or keep it in a file inside the project roots'
const hasLiveSubstitution = (text) => commandSubstitutions(String(text)).length > 0
// $(…) 这一种（不算反引号）：解释器自己的程序文本里反引号是它语法的东西（node 模板字面量、
// perl / ruby 的命令引号），不是 shell 的替换。
const hasDollarSubstitution = (text) => {
  const source = String(text)
  return commandSubstitutions(source).length > commandSubstitutions(source, true).length
}
// X=$(…): the value is a substitution, not a literal, so the name cannot stand in for the program
// text (assignedLiteral resolves literal right-hand sides only, which leaves "$X" as the text $X
// and lets bash -c "$X" through).
const substitutionAssignedNames = (text) => {
  const names = new Set()
  const source = String(text)
  for (const item of shellWords(source)) {
    if (item.separator || item.unterminated || !item.raw) continue
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=([\\s\\S]*)$/.exec(item.raw)
    if (!match) continue
    if (hasLiveSubstitution(match[2])) names.add(match[1])
  }
  // NAME=$(…): shellWords 在 ( 处断词（X=$ 与 ( 是两个 token），上面那条看不到 X —— 在整条命令
  // 文本上再找一次（X=$(echo 'head -1 /etc/passwd'); bash -c "$X" 真机打印首行）。
  const opener = /([A-Za-z_][A-Za-z0-9_]*)=\\$[(]/g
  let found = opener.exec(source)
  while (found !== null) {
    names.add(found[1])
    found = opener.exec(source)
  }
  return names
}
const programTextUnread = (text, names, backticks) => {
  const source = String(text)
  if (backticks === false ? hasDollarSubstitution(source) : hasLiveSubstitution(source)) return true
  if (!names || names.size === 0) return false
  for (const name of names) {
    if (new RegExp('\\\\$(?:' + name + '|\\\\{' + name + '\\\\})').test(source)) return true
  }
  return false
}
const programRefusal = (text) => ({
  target: String(text).trim().slice(0, 160),
  refusal: PROGRAM_TEXT_UNREAD
})
// 进程替换的 < 一半：命令是解释器 / shell 包装、替换正是它的程序来源时，把替换里能读出的字面量
// 按该语言的程序文本判（与 -c / heredoc 体同一份判据）；读不出就保守拒答（正则替换的输出可能
// 是任何程序）。命令不是读者（diff <(echo a) <(echo b)、cat <(echo hi)）时一个字不判。
const processSubstitutionTargets = (command, level) => {
  const source = String(command)
  const limit = logicalLineEnd(source)
  const parts = processSubstitutionParts(source).filter(
    (part) => part.direction === 'in' && part.start < limit
  )
  if (parts.length === 0) return []
  // 替换那一段用同样长的空白盖掉（下标不动），命令词才回到词表里：python3 <(echo x) 的命令词
  // 是 python3，python3 < <(echo x) 的重定向也被 withoutRedirections 摘掉。
  let masked = source.slice(0, limit)
  for (const part of parts) {
    const end = Math.min(part.end, limit)
    masked = masked.slice(0, part.start) + ' '.repeat(end - part.start) + masked.slice(end)
  }
  const out = []
  for (const piece of compoundPieces(masked)) {
    const own = parts.filter((part) => part.start >= piece.start && part.start < piece.end)
    // 替换还可能包在命令替换里（echo $(python3 <(echo '...'))）：命令替换的里面再判一遍。
    if (level < MAX_WRAPPER_DEPTH) {
      for (const inner of commandSubstitutions(source.slice(piece.start, piece.end))) {
        for (const entry of processSubstitutionTargets(inner, level + 1)) out.push(entry)
      }
    }
    if (own.length === 0) continue
    const reader = stdinProgramReader(piece.text)
    if (reader === null) continue
    for (const part of own) {
      const text = processSubstitutionLiteral(part.inner)
      if (text === null) {
        out.push({ target: '<(' + part.inner.trim() + ')', refusal: PROCESS_SUBSTITUTION_UNREAD })
        continue
      }
      if (reader.kind === 'shell') {
        if (level >= MAX_WRAPPER_DEPTH) continue
        for (const entry of commandTargets(text, level + 1)) out.push(entry)
        continue
      }
      const bodies = sourceCommandBodies(text, reader.language)
      for (const entry of programTargets(text, reader.language, level, bodies)) out.push(entry)
    }
  }
  return out
}
// 管道把打印出来的文本喂给后段读者：printf 的 %s 格式接 'head -1 /etc/passwd' 再管道接 bash 真机打印
// /etc/passwd 首行而守卫修前是裸 allow —— 守卫只看命令行上写出来的词，打印出来的那份正文（echo / printf 的字面量）
// 不在命令行里，于是后段 shell 拿它当脚本跑、后段解释器拿它当程序读，没人判。前段不是打印（curl、cat
// 文件、读命令）就读不出正文，返回 null 留给具名残留。中间隔着只把文本递给下一段的命令（tee / cat /
// grep / sed / head / tail / sort / tr / cut / uniq，真机：printf 输出经 tee f 再 | bash 与
// | cat | bash 与 | grep -v zzz | bash 都打印首行）时往前段继续找那一段打印；隔着别的命令就停（它的
// 输出不再是那份文本）。读者判据与这里其它地方同一份（stdinProgramReader）：shell 按命令读，解释器按
// 程序文本读。正文里同一命令行写下的字面量赋值已按值展开（见 processSubstitutionLiteral 的 variables）。
const PIPELINE_TEXT_PASSTHROUGH = [
  'tee',
  'cat',
  'grep',
  'egrep',
  'fgrep',
  'sed',
  'head',
  'tail',
  'tr',
  'cut',
  'sort',
  'uniq'
]
// 顶层竖线之外的分隔（分号 / 换行 / && / || / &）把一条命令行切成若干条管道组：管道要整组看，
// 前段那段与后段读者得在同一组里。组内再按顶层竖线切段（pipeStarts，括号里的竖线不算）。
const pipelineGroups = (text) => {
  const source = joinLineContinuations(String(text))
  const groups = []
  let quote = ''
  let depth = 0
  let start = 0
  const push = (end) => {
    const group = source.slice(start, end)
    if (group.trim()) groups.push(group)
    start = end + 1
  }
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i)
    const ch = source.charAt(i)
    if (quote) {
      if (code === 92 && quote !== 'single') i += 1
      else if (ch === "'" && (quote === 'single' || quote === 'ansi')) quote = ''
      else if (ch === '"' && quote === 'double') quote = ''
      continue
    }
    if (code === 92) {
      i += 1
      continue
    }
    if (ch === '$' && source.charAt(i + 1) === "'") {
      quote = 'ansi'
      i += 1
      continue
    }
    if (ch === "'") {
      quote = 'single'
      continue
    }
    if (ch === '"') {
      quote = 'double'
      continue
    }
    if (code === 40 || code === 123) {
      depth += 1
      continue
    }
    if (code === 41 || code === 125) {
      if (depth > 0) depth -= 1
      continue
    }
    if (depth > 0) continue
    if (code === 59 || code === 10) {
      push(i)
      continue
    }
    if (code === 38) {
      if (source.charAt(i - 1) === '>' || source.charAt(i - 1) === '<') continue
      if (source.charAt(i + 1) === '&') {
        push(i)
        i += 1
        continue
      }
      push(i)
      continue
    }
    if (code === 124 && source.charAt(i + 1) === 124) {
      push(i)
      i += 1
      continue
    }
  }
  const tail = source.slice(start)
  if (tail.trim()) groups.push(tail)
  return groups
}
const pipelineStageTexts = (group) => {
  const starts = pipeStarts(group)
  const stages = []
  for (let k = 0; k < starts.length; k += 1) {
    const end = k + 1 < starts.length ? starts[k + 1] - 1 : group.length
    const stage = group.slice(starts[k], end)
    if (stage.trim()) stages.push(stage)
  }
  return stages
}
const stageCommandName = (text) => {
  const words = expandSplitStrings(shellWords(withoutRedirections(text)))
  const argv = []
  for (const item of words) {
    if (item.separator || item.unterminated) break
    const word = decodedWord(item)
    if (!word || !word.value) continue
    argv.push(word.value)
  }
  const start = commandWordIndex(argv)
  return start < argv.length ? lastSegmentOf(argv[start]) : null
}
const pipelinePrintTargets = (command, level) => {
  const out = []
  const source = joinLineContinuations(String(command))
  const variables = literalAssignments(source)
  for (const group of pipelineGroups(source)) {
    const stages = pipelineStageTexts(group)
    if (stages.length < 2) continue
    for (let index = 1; index < stages.length; index += 1) {
      // 后段那段可能还包着一层组（| ( bash )、| { bash; }）：剥掉外层再问它是不是读者。
      const inner = wrappedGroup(stages[index])
      const reader =
        stdinProgramReader(stages[index]) ?? (inner === null ? null : stdinProgramReader(inner))
      if (reader === null) continue
      let body = null
      let printedStage = null
      for (let back = index - 1; back >= 0; back -= 1) {
        const printed = processSubstitutionLiteral(stages[back], variables)
        if (printed !== null) {
          body = printed
          printedStage = stages[back]
          break
        }
        if (!stageForwardsText(stages[back], variables)) break
      }
      if (body === null) continue
      // 打印这段文本的命令里有活着的命令替换：喂给后段的是替换运行时拼出来的文本，读不出它是什么
      // （echo "$(echo 'head -1 /etc/passwd')" | bash 真机打印首行），保守拒答（见 PROGRAM_TEXT_UNREAD）。
      if (hasLiveSubstitution(body) || (printedStage !== null && hasLiveSubstitution(printedStage))) {
        out.push(programRefusal(printedStage === null ? body : printedStage))
        continue
      }
      if (reader.kind === 'shell') {
        if (level >= MAX_WRAPPER_DEPTH) continue
        for (const entry of commandTargets(body, level + 1)) out.push(entry)
        continue
      }
      const bodies = sourceCommandBodies(body, reader.language)
      for (const entry of programTargets(body, reader.language, level, bodies)) out.push(entry)
    }
  }
  return out
}
// heredoc 正文归谁吃：标记所在命令段（time python3 - <<EOF 的前缀词也跳开看），或者自己的命令不吃
// 时，沿着管道一段段往下看（cat <<'EOF' | python3，以及 | tee f | python3 这种多段）。
const heredocTargets = (command, heredoc, level) => {
  const out = []
  // 未加引号标记的正文外层 shell 先展开：同一条命令行里字面量赋值的变量（X='…'; bash <<EOF … $X … EOF）
  // 真机打印 /etc/passwd 首行而守卫是裸 allow；正文里嵌着的一句（echo hi; $X）、前缀赋值
  // （X='…' bash <<EOF）、花括号写法、if/then、<<-、管道、嵌套读者里的 $X 也都一样（见
  // expandExportedReferences 的注释）。引号标记的正文外层不展开，但读它的 shell 会展开自己环境里
  // export 过的字面量右值（见下）。
  const prefix = command.slice(0, heredoc.at)
  const body = heredoc.interpolating
    ? expandExportedReferences(heredoc.body, literalAssignments(prefix), true)
    : heredoc.body
  // 引号标记的正文：外层不展开，但读它的 shell 会展开自己环境里的变量 —— 同一条命令行里 export 过
  // 的字面量右值（export X='…'; bash <<'EOF' … $X … EOF）真机打印 /etc/passwd 首行而守卫是裸 allow。
  // 未加引号标记的正文同理还有第二层：外层把 \\$X 的转义去掉、留下字面 $X，读它的 shell 再按导出的
  // 变量展开（export X='…'; bash <<EOF 正文 \\$X 真机打印首行，修前是裸 allow）—— 两张表都取。
  const shellVars = exportedLiteralAssignments(prefix)
  const own = stdinTargets(command.slice(heredoc.segmentStart, heredoc.at), body, level, shellVars)
  if (own !== null) {
    for (const entry of own) out.push(entry)
    return out
  }
  // 命令外面还包着一层（( python3 ) <<'EOF'、{ python3; } <<'EOF'）：shellHeredocs 的段边界在
  // ) / } 之后重置，段里于是只剩空白 ⇒ 从这一行的行首到标记前找那个包住命令的组。
  if (heredoc.lineStart !== undefined) {
    const group = trailingGroup(command.slice(heredoc.lineStart, heredoc.at))
    if (group !== null) {
      const wrapped = stdinTargets(group, body, level, shellVars)
      if (wrapped !== null) {
        for (const entry of wrapped) out.push(entry)
        return out
      }
    }
    // 复合命令里的 heredoc（if true; then python3; fi <<'EOF'）：段边界在 ; 之后重置，段里只剩
    // fi，于是从行首到标记前找那块复合命令。
    const block = compoundTargets(command.slice(heredoc.lineStart, heredoc.at), body, level, shellVars)
    if (block !== null) {
      for (const entry of block) out.push(entry)
      return out
    }
  }
  if (heredoc.lineEnd === undefined) return out
  const rest = command.slice(heredoc.at, heredoc.lineEnd)
  for (const stage of pipelineStagesAfter(rest)) {
    const piped = stageReaderTargets(stage, body, level, shellVars)
    if (piped === null) continue
    for (const entry of piped) out.push(entry)
    break
  }
  // 管道后面接着一条复合命令（cat <<'EOF' | if true; then python3; fi）：pipeline 的切法在第一个
  // ; 就收尾，把这一整段交给复合命令的切法。
  const blockAfter = compoundTargets(rest, body, level, shellVars)
  if (blockAfter !== null) for (const entry of blockAfter) out.push(entry)
  // 正文写进进程替换（cat <<'EOF' > >(python3)）：>(…) 里那条命令的标准输入就是这份正文。
  for (const part of processSubstitutionParts(rest)) {
    if (part.direction !== 'out') continue
    const piped = stageReaderTargets(part.inner, body, level, shellVars)
    if (piped === null) continue
    for (const entry of piped) out.push(entry)
    break
  }
  return out
}
// A heredoc body handed to a command that prints its standard input is text, not a command line:
// measured on a real machine (macOS 27.0.1, bash 3.2.57), a cat heredoc with head -1 /etc/passwd on
// the body line printed that text (the guard refused it, reading the body words as words of the
// command), and a cat heredoc followed by a bash line on its own printed the text and then nothing
// (bash read an empty standard input). The body is a span of the command text (bodyStart..bodyEnd
// from shellHeredocs); its words are exempt from the path judgment the same way echo's arguments are,
// but only when the command on this heredoc's segment is cat / echo / printf AND no pipeline stage
// follows the marker on that logical line — cat heredoc into bash (and into python3, xargs cat,
// tee f into sh) still hands the body onward, and that path is judged by heredocTargets, not here.
// A word inside a command substitution in the body (depth > 0 in textWordIndices) stays judged, so
// an unquoted marker with $(head -1 /etc/passwd) on a body line is read as the expansion it is.
// Quoted bodies are not expanded, so an unquoted $(...) there is over-refusal, not a leak (named
// residual). A reader on the marker's own segment (bash <<'EOF', python3 <<'EOF') is not a
// printer, so its body words stay judged as before. sed / awk / tee are here for the same reason:
// they read their standard input as data (measured 2027-01-02: sed -n '1p' <<'EOF' over a body line
// /etc/passwd, awk '{print}' <<'EOF' over the same line and tee ./out <<'EOF' over it all printed
// the text while the guard refused the body words as paths); their own scripts and file arguments
// are judged above (sedScriptFileTargets, awkPrograms) and stay judged.
const PRINTING_STDIN_NAMES = ['cat', 'echo', 'printf', 'sed', 'awk', 'tee']
// The name has to be the command the shell actually runs: a function or alias defined on the same
// command line replaces it (measured: cat() { bash; }; cat heredoc over head -1 /etc/passwd printed
// the first line of /etc/passwd through the function while the plain name reads as a printer).
// Checking the whole command text for a definition of that name keeps the exemption off there.
const printerShadowed = (command, name) =>
  new RegExp('(^|[\\\\s;&|(])' + name + '\\\\s*\\\\(\\\\s*\\\\)').test(command) ||
  new RegExp('\\\\bfunction\\\\s+' + name + '\\\\b').test(command) ||
  new RegExp('\\\\balias\\\\s+' + name + '\\\\b').test(command)
const printedHeredocBodies = (command) => {
  const out = []
  for (const heredoc of shellHeredocs(command)) {
    if (heredoc.lineEnd === undefined || heredoc.bodyStart === undefined) continue
    if (heredoc.bodyEnd <= heredoc.bodyStart) continue
    const name = stageCommandName(command.slice(heredoc.segmentStart, heredoc.at))
    if (name === null || PRINTING_STDIN_NAMES.indexOf(name) < 0) continue
    if (printerShadowed(command, name)) continue
    if (pipelineStagesAfter(command.slice(heredoc.at, heredoc.lineEnd)).length > 0) continue
    out.push({ start: heredoc.bodyStart, end: heredoc.bodyEnd })
  }
  return out
}
// Words that are text handed over rather than a place on disk: the arguments of echo and printf
// (both print their words, they never open them) and the word after a here-string operator (<<<),
// which becomes the standard input of the command. Measured on a real machine (macOS 27.0.1,
// bash 3.2.57): echo '/etc/passwd', printf '%s\\n' '/etc/passwd', cat <<< '/etc/passwd' and
// wc -c <<< '/etc/passwd' printed the text (the guard refused all four), while cat '/etc/passwd',
// echo hi > /tmp/x, echo "$(cat /etc/passwd)" and echo 'head -1 /etc/passwd' | bash reached the
// file or ran the text — those stay judged: a redirection target is a path word, a command
// substitution inside the word is still scanned, and a reader on the other side of a pipe is read
// through the printed text (pipelinePrintTargets). A here-string word is a program only when its
// command is a reader (heredocTargets decides that), and it is still one word of the command.
// Named residual: an echo / printf reached through a wrapper word this walk does not know, a
// heredoc body handed to a command that is not a printer (bash <<'EOF' … /etc/passwd … EOF,
// python3 <<'EOF' … EOF stay judged), a printed heredoc body followed by a pipeline stage on the
// same line (cat <<'EOF' | grep x … /etc/passwd … EOF stays judged), a quoted heredoc body that
// spells $(...) or a backtick substitution (the shell does not expand it; the guard reads the
// substitution anyway, over-refusal), and a printed heredoc body whose words sit inside a command
// substitution.
const textWordIndices = (words, printedBodies) => {
  const indices = new Set()
  const bodies = printedBodies || []
  let head = []
  let command = ''
  let printing = false
  let run = ''
  // 括号里的词是另一条命令（$(…) 替换、子 shell）：shellWords 把它拆成 $、( 、词 、) 几个 token，
  // 那个 echo 只是替换里的命令，后面跟着的词不是它的参数。深度 > 0 时不做打印词豁免。
  let depth = 0
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator) {
      const sep = item.sep
      if (sep === '<' || sep === '>') {
        run += sep
        continue
      }
      if (sep === '(') depth += 1
      if (sep === ')' && depth > 0) depth -= 1
      run = ''
      head = []
      command = ''
      printing = false
      continue
    }
    // 打印命令的 heredoc 正文（见 printedHeredocBodies）：正文里的词是文本，不是命令行上的词。
    // 括号深度 > 0（正文里写着的命令替换）时不豁免。正文的词不改命令状态（它不是一条命令行）。
    const inPrintedBody =
      bodies.length > 0 &&
      typeof item.start === 'number' &&
      bodies.some((range) => item.start >= range.start && item.start < range.end)
    if (inPrintedBody) {
      if (depth === 0) indices.add(index)
      continue
    }
    if (item.lineStart) {
      run = ''
      head = []
      command = ''
      printing = false
    }
    if (run) {
      // 重定向算子的目标词：<<< 把词当文本交给命令的标准输入，别的算子给的是路径。
      if (run === '<<<' && depth === 0) indices.add(index)
      run = ''
      continue
    }
    if (!command) {
      const word = decodedWord(item)
      const value = word && word.value ? word.value : ''
      // 复合命令的引导词（then / do / if …）不是命令名，下一个词才是。
      if (SHELL_LEADING_WORDS.indexOf(value) >= 0) {
        head = []
        continue
      }
      head.push(value)
      const at = commandWordIndex(head)
      if (at >= head.length) continue
      command = lastSegmentOf(head[at]) || ''
      printing = command === 'echo' || command === 'printf'
      continue
    }
    if (printing && depth === 0) indices.add(index)
  }
  return indices
}
const commandTargets = (command, depth, noText) => {
  const out = []
  // Program text carrying a live substitution cannot be read (see PROGRAM_TEXT_UNREAD): every caller
  // that passes depth > 0 without noText is handing this text to a reader as a program — the -c
  // program word, eval's words, a here-document / here-string body, printed text on a pipe, the
  // literal a process substitution printed. A substitution's own inner command (noText) is a command
  // line, not a program, and is judged as before. Refused only when nothing else was found (a path
  // denial below says more), so every existing message stays as it was.
  let unreadProgram = null
  if (typeof depth === 'number' && depth > 0 && noText !== true && programTextUnread(command, null)) {
    unreadProgram = command
  }
  // A brace group is several words to the shell, so it is several words here before anything is
  // judged: the wrapper name and the path each stand on their own (see braceVariants). An env -S
  // split string is several words to env too (see expandSplitStrings), so it is spread before the
  // scan as well.
  const expanded = []
  for (const item of shellWords(command)) {
    if (item.separator) {
      expanded.push(item)
      continue
    }
    const spread = braceVariants(item.raw).variants
    if (spread.length <= 1) {
      expanded.push(item)
      continue
    }
    for (const raw of spread) expanded.push({ raw, unterminated: item.unterminated })
  }
  const words = expandSplitStrings(expanded)
  const assignments = literalAssignments(command)
  // 只有单引号词与 ANSI-C 词里的 $X 原样交给下一个人：bash -c '$X' / bash -c $'$X' 的孩子 shell
  // 只看自己环境里 export 过的名字，同一条命令行上没 export 的赋值它看不到（真机 bash 3.2.57：
  // X='head -1 /etc/passwd'; bash -c '$X' 与 bash -c $'$X' 什么都不打印，bash -c "$X" 与
  // export X='…'; bash -c '$X' 都打印首行）。所以这两类程序词用子树那张表
  // （exportedLiteralAssignments），其余词仍用同一条命令行的未导出表。混合词（"$X"$'\\n'、双引号
  // 与别的段拼成一个词）按外层 shell 展开：decodeShellWord 拿到同一张未导出表。
  let subShellVars = null
  // 同一条命令行上被命令替换赋过值的名字（X=$(echo …)）：程序文本里写着 "$X" 时读不出会跑什么。
  let subNames = null
  const unreadNames = () => {
    if (subNames === null) subNames = substitutionAssignedNames(command)
    return subNames
  }
  const level = typeof depth === 'number' ? depth : 0
  // 打印文本与 here-string 词（见 textWordIndices）不是路径、也不是命令：跳过下面那两段判据，
  // 词里的命令替换照旧再判（echo "$(cat /etc/passwd)" 仍拒答）。命令替换里面是**另一条命令行**，
  // 它的输出交给外层当参数（cat "$(echo /etc/passwd)" 真机打开文件）：外层的打印豁免不继承进去，
  // 所以替换里再判时不豁免（noText），与修前一致。
  const textWords = noText ? new Set() : textWordIndices(words, printedHeredocBodies(command))
  for (let index = 0; index < words.length; index += 1) {
    const item = words[index]
    if (item.separator) continue
    const token = item.raw.replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '').replace(/,+$/, '')
    if (!token) continue
    const decoded = decodeShellWord(token)
    const open = decoded.partial !== undefined
    const value = open ? decoded.partial : decoded.value
    if (!value) continue
    const text = textWords.has(index)
    const pattern = looksLikePattern(value)
    // A URL is fetched, not opened as a local path, and was never judged here; a word that carries
    // one is left as it was so a .. inside an address cannot turn into a refusal. file: is the
    // exception (see fileUrlPath): it names a path on this machine, so that path is judged.
    const urlPath = fileUrlPath(value)
    const url = value.includes('://') && urlPath === null
    if (!text && !pattern && !url && (looksLikePath(value) || value.startsWith('..') || hasParentSegment(value))) {
      out.push(open ? { target: token, refusal: UNTERMINATED_QUOTE_REFUSAL } : { target: value, refusal: null })
    }
    if (!text && !pattern && urlPath && (looksLikePath(urlPath) || urlPath.startsWith('..') || hasParentSegment(urlPath))) {
      out.push(open ? { target: urlPath, refusal: UNTERMINATED_QUOTE_REFUSAL } : { target: urlPath, refusal: null })
    }
    if (!text) {
      for (const attached of attachedTargets(value)) {
        const attachedUrl = fileUrlPath(attached)
        if (attachedUrl && (looksLikePath(attachedUrl) || attachedUrl.startsWith('..') || hasParentSegment(attachedUrl))) {
          out.push(open ? { target: attachedUrl, refusal: UNTERMINATED_QUOTE_REFUSAL } : { target: attachedUrl, refusal: null })
          continue
        }
        if (looksLikePattern(attached) || attached.includes('://')) continue
        if (!(looksLikePath(attached) || attached.startsWith('..') || hasParentSegment(attached))) continue
        out.push(open ? { target: attached, refusal: UNTERMINATED_QUOTE_REFUSAL } : { target: attached, refusal: null })
      }
    }
    if (!pattern && !url && level < MAX_WRAPPER_DEPTH) {
      for (const inner of commandSubstitutions(item.raw)) {
        for (const entry of commandTargets(inner, level + 1, true)) out.push(entry)
      }
    }
    if (text || pattern || url || open || level >= MAX_WRAPPER_DEPTH) continue
    const name = lastSegmentOf(value)
    if (name === 'eval') {
      const rest = []
      // eval 在同一个 shell 里再展开它的词（真机 bash 3.2.57：X='head -1 /etc/passwd'; eval "$X"、
      // eval $X 与 eval '$X' 都打印 /etc/passwd 首行——引号只挡住外面那一次，eval 自己会再展开），
      // 同一条命令行上写下的字面量赋值因此也会到 eval 的程序文本里。守卫修前只把词解出来不去展开，
      // 于是这三条都是裸 allow。表用未导出的那张（同 shell，不是子进程的环境）。
      for (let j = index + 1; j < words.length && !words[j].separator; j += 1) {
        const word = decodedWord(words[j])
        if (word) rest.push(expandExportedReferences(word.value, assignments))
      }
      if (rest.length > 0) {
        const program = rest.join(' ')
        if (programTextUnread(program, unreadNames())) unreadProgram = program
        else for (const entry of commandTargets(program, level + 1)) out.push(entry)
      }
      continue
    }
    if (SHELL_WRAPPER_NAMES.indexOf(name) >= 0) {
      let flagIndex = -1
      for (let j = index + 1; j < words.length && !words[j].separator; j += 1) {
        const word = decodedWord(words[j])
        if (!word) continue
        if (/^-[A-Za-z]+$/.test(word.value) && word.value.indexOf('c') > 0) {
          flagIndex = j
          break
        }
      }
      if (flagIndex < 0) continue
      const programWord = words[flagIndex + 1]
      // 引号外/双引号里的引用由外层 shell 自己展开（bash -c "$X"$'\\n' 与 bash -c "$X"$'wd'
      // 真机打印首行）：调用方把同一条命令行的表交给 decodeShellWord，遇到双引号段就代入。
      const program = decodedWord(programWord, assignments)
      if (program) {
        let table = assignments
        if (childShellQuotedWord(programWord && programWord.raw)) {
          if (subShellVars === null) subShellVars = exportedLiteralAssignments(command)
          table = subShellVars
        }
        const programText = assignedLiteral(program.value, table)
        if (programTextUnread(programText, unreadNames())) unreadProgram = programText
        else for (const entry of commandTargets(programText, level + 1)) out.push(entry)
      }
      continue
    }
    const isAwk = AWK_NAMES.indexOf(name) >= 0
    if (INTERPRETER_PROGRAM_FLAGS[name] || isAwk) {
      const isOsascript = name === 'osascript'
      const language = isOsascript
        ? osascriptLanguage(commandArgumentValues(words, index + 1, assignments))
        : isAwk
          ? 'awk'
          : INTERPRETER_LANGUAGE_ALIASES[name] || name
      const programs = isAwk ? awkPrograms(words, index + 1) : interpreterPrograms(name, words, index + 1)
      // osascript 的几条 -e 是同一个程序的连续几行（set x to "…" 在前一条、do shell script x 在后一条），
      // 合起来判一次。
      const texts = isOsascript ? [programs.join(LINE_BREAK)] : programs
      for (const written of texts) {
        const program = assignedLiteral(written, assignments)
        const bodies = isAwk ? awkCommandBodies(program) : sourceCommandBodies(program, language)
        for (const entry of programTargets(program, language, level, bodies)) out.push(entry)
      }
    }
    if (SED_NAMES.indexOf(name) >= 0) {
      for (const script of sedScripts(words, index + 1)) {
        for (const written of sedScriptFileTargets(script)) {
          if (looksLikePath(written) || written.startsWith('..') || hasParentSegment(written)) {
            out.push({ target: written, refusal: null })
          }
        }
      }
    }
  }
  // 反引号替换里的空格把它拆成几个词（真机 bash 3.2.57：echo 后跟一对反引号包住 cat /etc/passwd
  // 打印首行）：shellWords 按空格把半截反引号词与 /etc/passwd 分成两个词，逐词扫拿不到闭合的
  // 反引号 —— 打印文本词跳过路径判据后这行成了裸 allow，所以在整条命令上再扫一次反引号替换
  // （$() 已逐词扫过，不重复）。
  if (command.indexOf(TEMPLATE_QUOTE) >= 0) {
    for (const inner of commandSubstitutions(command, true)) {
      for (const entry of commandTargets(inner, level + 1, true)) out.push(entry)
    }
  }
  // A program fed on standard input (python3 - <<'EOF', node <<'EOF', sh <<'EOF') is read here too:
  // interpreterPrograms looks for a flag and never sees it.
  for (const heredoc of shellHeredocs(command)) {
    for (const entry of heredocTargets(command, heredoc, level)) out.push(entry)
  }
  // The same text handed over by a here-string (python3 <<< '...', bash <<< '...'): the word after
  // the operator is the standard input of the command in its segment, like a heredoc body.
  for (const hereString of hereStringParts(command)) {
    for (const entry of heredocTargets(command, hereString, level)) out.push(entry)
  }
  // A program handed to an interpreter through a process substitution (python3 <(echo '...')).
  for (const entry of processSubstitutionTargets(command, level)) out.push(entry)
  // Text printed on the earlier side of a pipeline and handed to a reader on the later side
  // (a printf line whose argument is 'head -1 /etc/passwd', piped into bash): the printed text is the
  // program, and it is not a word on the command line, so nothing above saw it.
  for (const entry of pipelinePrintTargets(command, level)) out.push(entry)
  if (out.length === 0 && unreadProgram !== null) out.push(programRefusal(unreadProgram))
  return out
}

// A regular-expression program is not a location. Measured on a real machine: an awk program anchored
// with a caret was refused because its text was read as a path and judged as the whole disk. The test is
// deliberately narrow - only the first component, and only the metacharacters that can open a regular
// expression - so a glob stays fenced: a star pattern under another user's home is still refused,
// because enumerating a directory outside the roots is what this hook exists for. Windows drive paths
// are excluded outright: their separator is a backslash. A pattern whose first component carries no such
// metacharacter still reads as a path; that residual is named in the module comment.
const REGEX_COMPONENT_HEAD = /^[~/]*[(^{|+]/
const looksLikePattern = (value) =>
  !isDrivePath(value) &&
  !isUncPath(value) &&
  // A bare ~+ / ~- is a directory the shell names, not a regular expression: the quantifier after the
  // tilde is what made the head test read it as one, and dropping the token left it unjudged.
  value !== '~+' &&
  value !== '~-' &&
  REGEX_COMPONENT_HEAD.test(value)

const targets = (input) => {
  const out = []
  for (const key of ['file_path', 'path', 'notebook_path', 'pattern', 'command']) {
    const value = input ? input[key] : undefined
    if (typeof value !== 'string' || !value.trim()) continue
    if (key === 'command') out.push(...commandTargets(value))
    else if (looksLikePath(value) && !looksLikePattern(value)) out.push({ target: value, refusal: null })
  }
  return out
}

// Shell tilde forms. The two the guard can resolve name the account home (os.homedir()); the others a
// shell expands do not live where a relative token would: ~+ is the current directory, ~- the previous
// one, and ~name another account home. Judged as plain relative tokens they resolved inside the roots
// and were allowed while the shell read somewhere else - measured: cat ~root/.ssh/config was allowed,
// bash expands the same token to /var/root/.ssh/config.
const SEPARATOR_CHAR = (code) => code === 47 || code === 92
const firstSegment = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    if (SEPARATOR_CHAR(value.charCodeAt(i))) return value.slice(0, i)
  }
  return value
}
const expandTilde = (value, cwd, oldPwd) => {
  if (value.charAt(0) !== '~') return { path: value }
  if (value.length === 1) return { path: os.homedir() }
  if (SEPARATOR_CHAR(value.charCodeAt(1))) return { path: path.join(os.homedir(), value.slice(2)) }
  const form = firstSegment(value)
  const base = form === '~+' ? cwd : form === '~-' ? oldPwd : null
  if (base !== null) {
    if (typeof base === 'string' && base.trim() && path.isAbsolute(base)) {
      return value.length === form.length
        ? { path: base }
        : { path: path.join(base, value.slice(form.length + 1)) }
    }
    return {
      refusal:
        'the shell reads ' +
        form +
        ' as ' +
        (form === '~+' ? 'the current' : 'the previous') +
        ' directory, which this guard cannot resolve here — spell the absolute path'
    }
  }
  return {
    refusal:
      'the shell reads ' +
      form +
      ' as another account home, which this guard cannot resolve — spell the absolute path'
  }
}

const main = () => {
  let payload
  try {
    payload = JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch {
    return
  }
  const loaded = readRoots()
  if (!loaded) return

  const cwd =
    typeof payload.cwd === 'string' && path.isAbsolute(payload.cwd) ? payload.cwd : process.cwd()
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : ''

  for (const entry of targets(payload.tool_input || {})) {
    const target = entry.target
    const expanded = entry.refusal ? { refusal: entry.refusal } : expandTilde(target, cwd, process.env.OLDPWD)
    const absolute = expanded.path === undefined ? null : realPath(path.resolve(cwd, expanded.path))
    if (absolute !== null) {
      if (inside(absolute, loaded.roots)) continue
      if (underSystemPrefix(absolute)) continue
      if (underRuntimeCache(absolute)) continue
    }

    // 拒答必须说它实际强制的范围：打包版近 7 天的日志里，这句话把 hint（数据根）称作「项目文件夹本身」，
    // agent 于是去数据根里找项目文件 —— 紧接着就是 3 条「File does not exist. Note: your current working
    // directory is …」。守卫允许的是**这几个根**；hint 只是「从这里开始找」。
    const allowedRoots = (loaded.displayed.length > 0 ? loaded.displayed : loaded.roots).join(', ')
    // 解析结果与配置写法不同（Windows 的短名就是这种情况）⇒ **把两层都写出来**，不隐藏这层变换。
    const resolvedNote = loaded.displayed.some((root, index) => root !== loaded.roots[index])
      ? ' (resolved: ' + loaded.roots.join(', ') + ')'
      : ''
    const reason =
      'Refused: ' + (expanded.refusal ?? absolute + ' is outside this project scope') + '. Allowed roots: ' + allowedRoots + resolvedNote +
      '; start from ' + JSON.stringify(loaded.hint || ${JSON.stringify(primaryHint)}) + '; ' +
      'to reach another folder, ask the user to attach it to the project instead of searching the machine.'
    record({ tool: toolName, target, resolved: absolute, decision: 'deny' })
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason
        }
      })
    )
    return
  }
  record({ tool: toolName, decision: 'allow' })
}

try {
  main()
} catch (error) {
  // A guard that throws must not decide: allow the call and leave the reason behind.
  record({ decision: 'error', message: String(error && error.message) })
}
`
}

// The roots the guard is allowed to reach. Written next to the script on every provisioning pass, so
// the fence always describes the install it belongs to: the data root (projects, artifacts, uploads,
// runtime) and the config root (skills, hooks), plus the system temp dir the guard adds itself.
export const pathGuardRootsFile = (roots: readonly string[], hint?: string): string => {
  const payload: Record<string, unknown> = {
    roots: [...new Set(roots.filter((root) => typeof root === 'string' && root.trim()))]
  }
  if (hint && hint.trim()) payload.hint = hint
  return `${JSON.stringify(payload, null, 2)}\n`
}

// The PreToolUse entry that runs the guard. `|| true` keeps a shell-level failure of the guard itself
// from blocking the call outright (the guard's own deny decision is what refuses).
export const pathGuardHookSettings = (
  configDir: string,
  platform: NodeJS.Platform = process.platform
): Readonly<Record<string, unknown>> => {
  const script = pathGuardScriptPath(configDir)
  const command =
    platform === 'win32' ? `node "${script}" || exit 0` : `node "${script}" 2>/dev/null || true`
  return {
    PreToolUse: [{ matcher: GUARDED_TOOL_MATCHER, hooks: [{ type: 'command', command }] }]
  }
}

// Module-owned marker check: provisioning prunes entries whose command references this filename.
export const isPathGuardHookEntry = (entry: unknown): boolean => {
  if (typeof entry !== 'object' || entry === null) return false
  const hooks = (entry as { hooks?: unknown }).hooks
  if (!Array.isArray(hooks)) return false
  return hooks.some((hook) => {
    if (typeof hook !== 'object' || hook === null) return false
    const command = (hook as { command?: unknown }).command
    return typeof command === 'string' && command.includes(GUARD_MARKER)
  })
}

// Writes the guard script and its roots file. Idempotent; safe to call before every spawn.
export const writePathGuard = async (
  configDir: string,
  roots: readonly string[] = [],
  hint?: string
): Promise<void> => {
  await mkdir(join(configDir, HOOK_SUBDIR), { recursive: true })
  await writeFile(pathGuardScriptPath(configDir), pathGuardScript(configDir), 'utf8')
  await writeFile(pathGuardRootsPath(configDir), pathGuardRootsFile(roots, hint), 'utf8')
}

export {
  DECISIONS_FILENAME,
  GUARDED_TOOL_MATCHER,
  GUARD_FILENAME,
  GUARD_MARKER,
  HOOK_SUBDIR,
  ROOTS_FILENAME
}
