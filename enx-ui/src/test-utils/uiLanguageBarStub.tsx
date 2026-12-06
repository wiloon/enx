// A jest stand-in for components/site/UiLanguageBar that exposes its props as
// data attributes. Use it as
//   jest.mock('@/components/site/UiLanguageBar', () =>
//     jest.requireActual('@/test-utils/uiLanguageBarStub'))

export default function UiLanguageBarStub(props: {
  prompts: Record<string, string>
  closeLabel: string
  renderedLocale: string
}) {
  return (
    <div
      data-testid="ui-language-bar"
      data-rendered={props.renderedLocale}
      data-close={props.closeLabel}
      data-en={props.prompts.en}
      data-zh={props.prompts.zh}
    />
  )
}
