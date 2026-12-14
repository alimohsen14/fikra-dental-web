import { describe, expect, it } from 'vitest'
import { diskLevel } from './adminDisk.ts'

const GB = 1024 ** 3
describe('diskLevel', () => {
  it('is fine under 60%, "plan" from 60%, "urgent" from 80%', () => {
    expect(diskLevel({ usedBytes: 6 * GB, totalBytes: 38 * GB })).toBe('ok')
    expect(diskLevel({ usedBytes: 59, totalBytes: 100 })).toBe('ok')
    expect(diskLevel({ usedBytes: 60, totalBytes: 100 })).toBe('plan')
    expect(diskLevel({ usedBytes: 79, totalBytes: 100 })).toBe('plan')
    expect(diskLevel({ usedBytes: 80, totalBytes: 100 })).toBe('urgent')
    expect(diskLevel({ usedBytes: 100, totalBytes: 100 })).toBe('urgent')
  })
  it('an empty answer is not an alarm', () => {
    expect(diskLevel({ usedBytes: 0, totalBytes: 0 })).toBe('ok')
  })
})
