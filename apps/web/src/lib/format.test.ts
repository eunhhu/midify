import { expect, test } from 'bun:test'
import { dayLabel, fmtAgo } from './format.ts'

// 이 기기 시간대 기준 (테스트도 기기 시간대로 날짜를 만든다)
const now = new Date(2026, 11, 7, 15, 0) // 2026-12-07 (월) 오후 3시
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString()

test('들은 때 짧게: 분 · 시간 · 어제 · 며칠 전 · 날짜', () => {
  expect(fmtAgo(new Date(now.getTime() - 20_000).toISOString(), now)).toBe('방금')
  expect(fmtAgo(at(2026, 12, 7, 14, 48), now)).toBe('12분 전')
  expect(fmtAgo(at(2026, 12, 7, 9, 30), now)).toBe('5시간 전')
  // 한 시간 안이면 자정을 넘어도 분으로, 넘으면 '어제'
  expect(fmtAgo(at(2026, 12, 6, 23, 50), new Date(2026, 11, 7, 0, 30))).toBe('40분 전')
  expect(fmtAgo(at(2026, 12, 6, 22, 50), new Date(2026, 11, 7, 0, 30))).toBe('어제')
  expect(fmtAgo(at(2026, 12, 3), now)).toBe('4일 전')
  expect(fmtAgo(at(2026, 11, 3), now)).toBe('11월 3일')
  expect(fmtAgo(at(2025, 11, 3), now)).toBe('2025년 11월 3일')
})

test('재생 기록 날짜 묶음: 오늘 · 어제 · 이번 주는 요일 · 그 전은 날짜', () => {
  expect(dayLabel(at(2026, 12, 7, 1), now)).toBe('오늘')
  expect(dayLabel(at(2026, 12, 6), now)).toBe('어제')
  expect(dayLabel(at(2026, 12, 3), now)).toBe('목요일')
  expect(dayLabel(at(2026, 11, 3), now)).toBe('11월 3일 (화)')
  expect(dayLabel(at(2025, 11, 3), now)).toBe('2025년 11월 3일')
})
