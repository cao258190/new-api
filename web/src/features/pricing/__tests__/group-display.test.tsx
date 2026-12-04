/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.
*/
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { useGroupNamesStore } from '@/stores/group-names-store'

import {
  LatencyTrendChart,
  ThroughputBarChart,
} from '../components/model-details-charts'

type Datum = { group: string; ttft?: number; throughput_tps?: number }
type ChartSpec = {
  data: { values: Datum[] }[]
  axes: {
    orient: string
    label?: { formatMethod?: (value: string) => string }
  }[]
  tooltip: {
    mark: { title: { value: (datum: Datum) => string } }
    dimension: {
      title?: { value: (datum: Datum) => string }
      content: { key: string | ((datum: Datum) => string) }[]
    }
  }
}
const { chart } = vi.hoisted(() => ({
  chart: vi.fn((_props: { spec: ChartSpec }) => null),
}))
vi.mock('@visactor/react-vchart', () => ({ VChart: chart }))
vi.mock('@/lib/use-chart-theme', () => ({
  useChartTheme: () => ({ resolvedTheme: 'light', themeReady: true }),
}))
vi.mock('@/lib/theme-radius', () => ({ useThemeRadiusPx: () => 4 }))

afterEach(() => {
  cleanup()
  useGroupNamesStore.setState({ names: {} })
})

/** Read the spec sent to the external chart renderer. */
function renderedChartSpec(): ChartSpec {
  const call = chart.mock.calls.at(-1)
  if (!call) throw new Error('Expected a rendered chart')
  return call[0].spec
}

test('formats throughput labels and both hover modes while retaining separate group identities', () => {
  useGroupNamesStore
    .getState()
    .setNames({ g_first: '图片专用', g_second: '图片专用' })
  const rows = [
    { group: 'g_first', throughput_tps: 12 },
    { group: 'g_second', throughput_tps: 24 },
  ]
  render(<ThroughputBarChart rows={rows} />)
  const spec = renderedChartSpec()
  expect(spec.data[0].values).toEqual(rows)
  expect(
    spec.axes
      .find((axis) => axis.orient === 'left')
      ?.label?.formatMethod?.('g_first')
  ).toBe('图片专用')
  expect(spec.tooltip.mark.title.value(rows[0])).toBe('图片专用')
  expect(spec.tooltip.dimension.title?.value(rows[0])).toBe('图片专用')
  act(() => useGroupNamesStore.getState().setNames({ g_first: '新名称' }))
  expect(renderedChartSpec().tooltip.mark.title.value(rows[0])).toBe('新名称')
})

test('uses group names in latency dimension tooltips without replacing the series IDs', () => {
  useGroupNamesStore.getState().setNames({ g_first: '图片专用' })
  render(
    <LatencyTrendChart
      series={[
        { group: 'g_first', timestamp: '2026-12-04T00:00:00Z', ttft_ms: 12 },
      ]}
    />
  )
  const spec = renderedChartSpec()
  const datum = spec.data[0].values[0]
  expect(datum.group).toBe('g_first')
  const key = spec.tooltip.dimension.content[0].key
  expect(typeof key === 'function' ? key(datum) : key).toBe('图片专用')
})
