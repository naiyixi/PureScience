import {
  serializeStoredReproductionGrade,
  storedReproductionGradeFromReport
} from '../../shared/reproduction-grade'
import type { ArtifactReproducibilityReport } from '../../shared/reproducibility'

/**
 * 把一次复现定级检查的结论写到版本旁（`reproduction-grade.json`），重开面板时读回。
 *
 * 落盘失败**不改写检查结论**：这次检查已经跑完并给出了报告，缓存只是让下一个读者看得见它 ——
 * 所以这里返回「写没写成」，由调用方决定打哪一行日志，绝不把写入异常抛回给检查的调用方。
 */
export const storeReproductionGrade = async (options: {
  report: Pick<ArtifactReproducibilityReport, 'checkedAt' | 'verdict' | 'grade'>
  write: (serialized: string) => Promise<void>
  onError?: (error: unknown) => void
}): Promise<boolean> => {
  const serialized = serializeStoredReproductionGrade(
    storedReproductionGradeFromReport(options.report)
  )
  try {
    await options.write(serialized)
    return true
  } catch (error) {
    options.onError?.(error)
    return false
  }
}
