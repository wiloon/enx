export function createFakeAiLookup() {
  return {
    billingUrl: (src: string) => `https://enx.example.test/billing?src=${src}`,
    stopAutomaticAiLookup: jest.fn(),
    lookupWithAi: jest.fn(),
    shouldShowAiNotice: jest.fn().mockResolvedValue(false),
    acknowledgeAiNotice: jest.fn(),
  }
}
