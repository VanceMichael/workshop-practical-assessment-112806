// 机台证据：采样入库、时钟校准更正、复核标记，以及按工件与执行阶段的找回
import { fail } from './util.mjs'

const REQUIRED_FIELDS = ['station', 'clockRev', 'workpiece', 'step', 'operatorBadge', 'tick', 'group']

export const sampleKey = sample =>
  [sample.station, sample.workpiece, sample.step, sample.tick].join('|')

// 入库一批机台导出记录；若时钟校准更正改变了操作者，自动开立复核
export function ingestSamples(store, curriculum, samples) {
  if (!Array.isArray(samples) || samples.length === 0) fail(422, '需要非空 samples 数组')
  const ingested = []
  const reviews = []
  for (const raw of samples) {
    for (const field of REQUIRED_FIELDS) {
      if (raw[field] === undefined) fail(422, `采样缺少字段 ${field}`)
    }
    const sample = { id: 'SMP' + (store.ofType('sample.ingested').length + 1), ...raw }
    store.append('sample.ingested', { sample })
    ingested.push(sample)
    if (raw.correctionOf) {
      const changed = store.ofType('sample.ingested').map(event => event.sample)
        .find(other => other.id !== sample.id &&
          sampleKey(other) === sampleKey(sample) &&
          other.clockRev === raw.correctionOf &&
          other.operatorBadge !== raw.operatorBadge)
      const alreadyOpen = openReviews(store)
        .some(review => review.workpiece === sample.workpiece && review.step === sample.step)
      if (changed && !alreadyOpen) {
        const review = {
          id: 'RV' + (store.ofType('review.opened').length + 1),
          workpiece: sample.workpiece,
          step: sample.step,
          reason: 'clock-operator-mismatch',
          detail: `工位时钟校准版本 ${raw.clockRev} 将操作者由 ${changed.operatorBadge} 更正为 ${raw.operatorBadge}，与登录人不符，需复核`,
          sampleIds: [changed.id, sample.id],
        }
        store.append('review.opened', { review })
        reviews.push(review)
      }
    }
  }
  return { ingested, reviews }
}

// 每个（机台、工件、阶段、拍点）只取最新时钟校准版本的记录
export function effectiveSamples(store) {
  const byKey = new Map()
  for (const event of store.ofType('sample.ingested')) {
    const sample = event.sample
    const key = sampleKey(sample)
    const current = byKey.get(key)
    if (!current || sample.clockRev > current.clockRev) byKey.set(key, sample)
  }
  return [...byKey.values()]
}

export function openReviews(store) {
  const closed = new Set(store.ofType('review.closed').map(event => event.reviewId))
  return store.ofType('review.opened').map(event => event.review)
    .filter(review => !closed.has(review.id))
}

export function isSegmentUnderReview(store, workpiece, step) {
  return openReviews(store).some(review => review.workpiece === workpiece && review.step === step)
}

export function closeReview(store, reviewId, teacher, note) {
  const review = openReviews(store).find(item => item.id === reviewId)
  if (!review) return null
  store.append('review.closed', { reviewId, teacher: teacher ?? null, note: note ?? null })
  return review
}
