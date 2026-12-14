import { THEME_PREFERENCE_KEY } from './themeStorage'

// The inline <head> script (ADR-087 Decision 8): it adds `.dark` to <html>
// before first paint. A string because it runs before any bundle; it mirrors
// parseThemePreference and resolveTheme, and a unit test runs it against them.
export const PRE_PAINT_THEME_SCRIPT = `(function(){var d=false;try{var p=window.localStorage.getItem(${JSON.stringify(THEME_PREFERENCE_KEY)});d=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches)}catch(e){try{d=window.matchMedia('(prefers-color-scheme: dark)').matches}catch(e2){}}if(d)document.documentElement.classList.add('dark')})()`
