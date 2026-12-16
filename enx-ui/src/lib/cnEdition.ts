import { TOPUP_TIERS, type TopupOption } from './plans'

// The China edition's public profile (#1424, ADR-035 Decisions 3 and 4,
// ADR-096 as amended by ADR-106, ADR-104). Public data with no I/O: what the
// filed website shows about its operator.

export type PublicSecurityRecord = {
  // The record as printed, e.g. "浙公网安备 33010002000000号".
  number: string
  // The numeric code the record query link takes.
  code: string
}

export type CnEditionProfile = {
  operator: string
  siteName: string
  icp: { number: string; url: string }
  // Empty until the filing is approved; the footer then shows the number, the
  // badge and the query link.
  publicSecurityRecord: PublicSecurityRecord | null
  contactEmail: string
  privacyEmail: string
  hosting: { provider: string; region: string }
  // Served from the site's own origin: the review pages request nothing from
  // another origin.
  demoPoster: string
  publicSecurityBadge: string
}

export const CN_EDITION_PROFILE: CnEditionProfile = {
  operator: '星钺（大连）科技有限公司',
  siteName: '星钺英语阅读',
  icp: { number: '辽ICP备2026029069号-1', url: 'https://beian.miit.gov.cn/' },
  publicSecurityRecord: null,
  contactEmail: 'support@catglish.net',
  privacyEmail: 'privacy@catglish.net',
  hosting: { provider: 'Alibaba Cloud', region: 'cn-hangzhou' },
  demoPoster: '/landing/cn-reading-demo.webp',
  publicSecurityBadge: '/landing/public-security-badge.svg',
}

export function publicSecurityQueryUrl(record: PublicSecurityRecord): string {
  return `https://beian.mps.gov.cn/#/query/webSearch?code=${encodeURIComponent(record.code)}`
}

// Preview RMB prices for the top-up tiers (ADR-104), until the enx-api
// pricing response replaces them. The owner revisits these before payments
// open. The credit quantities come from TOPUP_TIERS.
const TOPUP_PREVIEW_CNY: Record<TopupOption['tier'], number> = {
  small: 15,
  medium: 35,
  large: 68,
}

export type CnTopupPreview = {
  option: TopupOption
  priceCny: number
}

export function cnTopupPreview(): CnTopupPreview[] {
  return TOPUP_TIERS.map((option) => ({
    option,
    priceCny: TOPUP_PREVIEW_CNY[option.tier],
  }))
}
