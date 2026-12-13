// Public help articles on the website (enx-ui). Resolved against the origin of
// the configured frontend base URL, which may carry a path or trailing slash.

export const EXPLANATION_LANGUAGE_HELP_PATH = '/help/explanation-language'

export const helpArticleUrl = (
  frontendBaseUrl: string,
  path: string
): string => new URL(path, new URL(frontendBaseUrl).origin).href
