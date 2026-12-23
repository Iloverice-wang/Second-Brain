export interface KnowledgeTaxonomyBranch {
  root: string
  domain: string
  sections: string[]
}

export const KNOWLEDGE_TAXONOMY: KnowledgeTaxonomyBranch[] = [
  {
    root: '人工智能',
    domain: '大模型推理',
    sections: ['投机解码', '解码机制', '推理基础设施', '模型架构']
  },
  {
    root: '具身智能',
    domain: '视觉语言导航',
    sections: ['导航方法', '记忆与规划', '数据集与环境', '评测任务']
  },
  {
    root: '具身智能',
    domain: '机器人学习',
    sections: ['生成式动作', '策略学习', '感知与控制', '数据与评测']
  },
  {
    root: '人工智能',
    domain: '机器学习基础',
    sections: ['神经网络', '经典算法', '训练方法', '表示学习']
  }
]

interface ClassifierRule {
  path: string[]
  titleTerms: RegExp
  bodyTerms: RegExp
}

const rules: ClassifierRule[] = [
  {
    path: ['人工智能', '大模型推理', '投机解码'],
    titleTerms: /speculative|投机|推测解码|draft|drafter|dspark|dflash|eagle|suffix decay|causal correction/i,
    bodyTerms: /投机解码|推测解码|speculative decoding|draft token|草稿模型|并行草稿|suffix decay|接受率/i
  },
  {
    path: ['人工智能', '大模型推理', '推理基础设施'],
    titleTerms: /kv[ -]?cache|缓存|cuda graph|paged attention|vllm|continuous batching/i,
    bodyTerms: /kv[ -]?cache|键值缓存|推理服务|显存|cache management|paged attention|continuous batching/i
  },
  {
    path: ['人工智能', '大模型推理', '解码机制'],
    titleTerms: /autoregressive|自回归|解码|jacobi|token|causal attention|因果注意/i,
    bodyTerms: /自回归解码|autoregressive decoding|jacobi decoding|token generation|因果掩码|causal mask/i
  },
  {
    path: ['具身智能', '视觉语言导航', '数据集与环境'],
    titleTerms: /matterport|r2r|rxr|room.to.room|dataset|数据集|环境|benchmark/i,
    bodyTerms: /matterport|room-to-room|r2r|rxr|数据集|仿真环境|navigation benchmark/i
  },
  {
    path: ['具身智能', '视觉语言导航', '记忆与规划'],
    titleTerms: /memory|记忆|planner|规划|map|地图|world model/i,
    bodyTerms: /视觉语言导航|navigation|历史记忆|外部规划|路径规划|拓扑地图|world model/i
  },
  {
    path: ['具身智能', '视觉语言导航', '导航方法'],
    titleTerms: /vln|导航|navigation|nav|agent|智能体/i,
    bodyTerms: /视觉语言导航|vision-language navigation|具身导航|navigation agent|路径选择/i
  },
  {
    path: ['具身智能', '视觉语言导航', '评测任务'],
    titleTerms: /vqa|question answering|评测|指标/i,
    bodyTerms: /视觉问答|visual question answering|vqa|导航评测|success rate/i
  },
  {
    path: ['具身智能', '机器人学习', '生成式动作'],
    titleTerms: /flow matching|流匹配|diffusion|扩散|action flow/i,
    bodyTerms: /flow matching|流匹配|扩散策略|动作生成|velocity field|vector field/i
  },
  {
    path: ['具身智能', '机器人学习', '策略学习'],
    titleTerms: /vla|policy|策略|imitation|模仿|action chunk/i,
    bodyTerms: /vision-language-action|视觉语言动作|机器人策略|模仿学习|动作分块|action chunking/i
  },
  {
    path: ['具身智能', '机器人学习', '感知与控制'],
    titleTerms: /proprioception|本体感知|control|控制|vision encoder|视觉编码/i,
    bodyTerms: /机器人|本体感知|视觉编码器|控制信号|传感器|末端执行器/i
  },
  {
    path: ['人工智能', '机器学习基础', '训练方法'],
    titleTerms: /dropout|正则|loss|损失|optimization|优化/i,
    bodyTerms: /dropout|正则化|损失函数|梯度下降|优化器|训练稳定/i
  },
  {
    path: ['人工智能', '机器学习基础', '神经网络'],
    titleTerms: /transformer|attention|注意力|mlp|神经网络/i,
    bodyTerms: /transformer|attention|注意力机制|多层感知机|神经网络/i
  },
  {
    path: ['人工智能', '机器学习基础', '经典算法'],
    titleTerms: /random forest|随机森林|decision tree|决策树|xgboost|svm/i,
    bodyTerms: /随机森林|决策树|xgboost|支持向量机|机器学习算法/i
  }
]

const normalizedText = (value: string): string => value.replace(/\s+/g, ' ').trim()

export const inferKnowledgePath = (title: string, body = ''): string[] => {
  const normalizedTitle = normalizedText(title)
  if (!normalizedTitle || /^(?:未命名(?:知识点)?|新建知识(?:卡)?|知识点)$/u.test(normalizedTitle)) return ['待整理']

  let best: { path: string[]; score: number } | null = null
  for (const rule of rules) {
    const titleMatches = normalizedTitle.match(rule.titleTerms)?.length ?? 0
    const bodyMatches = body.match(rule.bodyTerms)?.length ?? 0
    const score = titleMatches * 5 + Math.min(bodyMatches, 4)
    if (score > 0 && (!best || score > best.score)) best = { path: rule.path, score }
  }
  return best?.path ?? ['待整理']
}

export const knowledgeDomainForPath = (path: string[]): string => {
  if (path.length >= 2) return path[1]
  return path[0] || '待整理'
}

export const normalizeKnowledgePath = (path: string[]): string[] => {
  const cleaned = path.map(normalizedText).filter(Boolean).slice(0, 3)
  return cleaned.length > 0 ? cleaned : ['待整理']
}
