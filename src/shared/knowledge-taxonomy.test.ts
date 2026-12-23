import { describe, expect, it } from 'vitest'
import { inferKnowledgePath, knowledgeDomainForPath, normalizeKnowledgePath } from './knowledge-taxonomy'

describe('knowledge taxonomy', () => {
  it('puts inference techniques into a stable knowledge address', () => {
    expect(inferKnowledgePath('DSpark', '并行草稿生成与 suffix decay')).toEqual([
      '人工智能',
      '大模型推理',
      '投机解码'
    ])
    expect(inferKnowledgePath('KV Cache', '推理时复用 Key 和 Value')).toEqual([
      '人工智能',
      '大模型推理',
      '推理基础设施'
    ])
  })

  it('distinguishes navigation and robot policy concepts', () => {
    expect(knowledgeDomainForPath(inferKnowledgePath('R2R 数据集'))).toBe('视觉语言导航')
    expect(inferKnowledgePath('Flow Matching', '用于机器人动作生成')).toEqual([
      '具身智能',
      '机器人学习',
      '生成式动作'
    ])
  })

  it('keeps unknown cards visible in the to-organize area', () => {
    expect(inferKnowledgePath('未命名知识点')).toEqual(['待整理'])
    expect(normalizeKnowledgePath([])).toEqual(['待整理'])
  })
})
