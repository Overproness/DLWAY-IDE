// "next-themes" for the vendored code: the same hook shape, backed by the web's own theme provider,
// which the desktop keeps in step with the IDE theme.
import { useTheme as useStudioTheme } from '@/hooks/use-theme';

export function useTheme() {
    const { theme, setTheme, resolvedTheme } = useStudioTheme();
    return { theme, setTheme: setTheme as (value: string) => void, resolvedTheme, themes: ['light', 'dark'], systemTheme: resolvedTheme };
}
