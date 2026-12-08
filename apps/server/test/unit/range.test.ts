import { describe, expect, test } from 'bun:test'
import { byteRange } from '../../src/hls/range.ts'

describe('byteRange', () => {
  test('헤더가 없거나 모양이 틀리면 전체', () => {
    expect(byteRange(null, 100)).toBeNull()
    expect(byteRange('', 100)).toBeNull()
    expect(byteRange('items=0-1', 100)).toBeNull()
    expect(byteRange('bytes=-', 100)).toBeNull()
    expect(byteRange('bytes=0-1,5-9', 100)).toBeNull() // 여러 구간은 무시
    expect(byteRange('bytes=9-5', 100)).toBeNull() // 거꾸로
  })

  test('AVPlayer가 처음 보내는 0-1', () => {
    expect(byteRange('bytes=0-1', 100)).toEqual({ start: 0, end: 1 })
  })

  test('끝을 넘으면 파일 끝까지 · 끝 없음', () => {
    expect(byteRange('bytes=10-999', 100)).toEqual({ start: 10, end: 99 })
    expect(byteRange('bytes=10-', 100)).toEqual({ start: 10, end: 99 })
  })

  test('끝에서 n바이트', () => {
    expect(byteRange('bytes=-30', 100)).toEqual({ start: 70, end: 99 })
    expect(byteRange('bytes=-300', 100)).toEqual({ start: 0, end: 99 })
  })

  test('파일 밖은 416', () => {
    expect(byteRange('bytes=100-', 100)).toBe('unsatisfiable')
    expect(byteRange('bytes=150-200', 100)).toBe('unsatisfiable')
    expect(byteRange('bytes=-0', 100)).toBe('unsatisfiable')
    expect(byteRange('bytes=0-1', 0)).toBe('unsatisfiable')
  })
})
