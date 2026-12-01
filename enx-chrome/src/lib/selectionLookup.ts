// Where a text selection is not looked up (#664). Unlike click lookup,
// selection lookup ignores the tag exclusions (<a>, <code>, ...): selecting is
// how a word there gets looked up at all.

export const EDITABLE_REGION_SELECTOR =
  '[contenteditable]:not([contenteditable="false"])'

// Text fields. Chrome reports a selection inside one through
// getSelection().toString(), so without this a double-click in a search box
// was looked up and the popover took the field's selection away.
const TEXT_FIELD_SELECTOR = 'input, textarea'

// True when any of `nodes` sits in an editable region or a text field (on
// every adapter) or in one of the adapter's lookupExcludedSelectors.
export const isSelectionLookupExcluded = (
  nodes: readonly (Node | null)[],
  adapterExclusions: readonly string[] = []
): boolean => {
  const selector = [
    EDITABLE_REGION_SELECTOR,
    TEXT_FIELD_SELECTOR,
    ...adapterExclusions,
  ].join(', ')
  return nodes.some(node => {
    const element = node instanceof Element ? node : node?.parentElement
    return element?.closest(selector) != null
  })
}
