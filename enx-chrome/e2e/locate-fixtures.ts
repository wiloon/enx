import type { Page } from '@playwright/test'

// Shared with the subsequent Locate integration: explicit sizes and line pitch
// make clipped text and overflowing columns independent of the host page.
export const locateFixtures = {
  wide: '<div id="clip" style="width:120px;overflow:hidden;border:5px solid;padding:4px"><div id="sentence"><span style="display:inline-block;width:1500px">Short text.</span></div></div>',
  partial:
    '<div id="clip" style="width:120px;overflow:hidden"><div id="sentence" style="white-space:nowrap">abcdefghijShort.abcdefghijklmno</div></div>',
  nested:
    '<div id="clip" style="width:130px;height:60px;overflow:auto;border:5px solid"><div style="width:250px;height:100px;overflow:hidden"><span id="sentence">Short text.</span></div></div>',
  inline:
    '<div id="clip" style="width:200px;overflow-x:clip;overflow-y:visible"><span id="sentence">A <span style="display:inline-block;width:100px;text-indent:-15px;overflow-x:clip;overflow-y:visible">middle</span></span></div>',
  wrapped: `<div id="sentence" style="width:100px">${'Word '.repeat(100)}</div>`,
  columns: `<div id="clip" style="width:200px;height:80px;overflow:hidden;columns:2;column-gap:20px"><div id="sentence">${'Word '.repeat(50)}</div></div>`,
  empty:
    '<div id="sentence"><span style="display:none">Hidden.</span><br></div>',
}

export async function openLocateFixture(
  page: Page,
  fixture: keyof typeof locateFixtures
) {
  await page.setViewportSize({ width: 800, height: 400 })
  await page.setContent(
    `<!doctype html><style>body { margin: 0; font: 16px/24px monospace; }</style>${locateFixtures[fixture]}`
  )
}
