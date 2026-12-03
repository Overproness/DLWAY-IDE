/**
 * Wallpaper and corner sticker that go with Doki themes. Moved from theme_engine.ts.
 */

function clearWallpaper(): void {
    const root = document.documentElement;
    root.style.setProperty('--dlway-sticker', 'none');
    root.style.setProperty('--dlway-wallpaper', 'none');
    document.body.classList.remove('has-theme-wallpaper');
}

/** Show the wallpaper for a theme, if it has one. Returns whether one is shown. */
export function applyThemeWallpaper(themeName: string): boolean {
    if (!/doki/i.test(themeName)) {
        clearWallpaper();
        return false;
    }
    return applyDokiAssets(themeName);
}

function applyDokiAssets(themeName: string): boolean {
    // Doki Theme Asset CDN Base URLs
    const STICKER_BASE = 'https://doki.assets.unthrottled.io/stickers/vscode/v2';
    const WALLPAPER_BASE = 'https://doki.assets.unthrottled.io/backgrounds/wallpapers/transparent';

    // This is a simplified mapper. In a full implementation, we'd use the DokiThemeDefinitions.js
    // but for now we'll match some popular ones and provide a mechanism to expand.
    const themeToAssetPath: Record<string, { sticker: string, wallpaper: string }> = {
        'Essex': { sticker: '/azurLane/essex/dark/essex_dark.png', wallpaper: '/essex_dark.png' },
        'Maika': { sticker: '/blendS/maika/dark/maika_dark.png', wallpaper: '/maika_dark.png' },
        'Mai Dark': { sticker: '/bunnySenpai/mai/dark/mai_dark.png', wallpaper: '/mai_dark.png' },
        'Makise Kurisu': { sticker: '/steinsGate/kurisu/dark/kurisu_dark.png', wallpaper: '/kurisu_dark.png' },
        'Zero Two Dark': { sticker: '/franxx/zeroTwo/dark/zero_two_dark.png', wallpaper: '/zero_two_dark.png' },
        'Rias Crimson': { sticker: '/highSchoolDxD/rias/dark/rias_dark.png', wallpaper: '/rias_dark.png' },
        'Rem': { sticker: '/reZero/rem/dark/rem_dark.png', wallpaper: '/rem_dark.png' },
        'Ram': { sticker: '/reZero/ram/dark/ram_dark.png', wallpaper: '/ram_dark.png' },
        'Emilia': { sticker: '/reZero/emilia/dark/emilia_dark.png', wallpaper: '/emilia_dark.png' },
        'Beatrice': { sticker: '/reZero/beatrice/dark/beatrice_dark.png', wallpaper: '/beatrice_dark.png' },
        'Megumin': { sticker: '/konosuba/megumin/dark/megumin_dark.png', wallpaper: '/megumin_dark.png' },
        'Aqua': { sticker: '/konosuba/aqua/dark/aqua_dark.png', wallpaper: '/aqua_dark.png' },
        'Darkness': { sticker: '/konosuba/darkness/dark/darkness_dark.png', wallpaper: '/darkness_dark.png' },
        'Tohru': { sticker: '/maidDragon/tohru/dark/tohru_dark.png', wallpaper: '/tohru_dark.png' },
        'Kanna': { sticker: '/maidDragon/kanna/dark/kanna_dark.png', wallpaper: '/kanna_dark.png' },
        'Rin': { sticker: '/fate/rin/dark/rin_dark.png', wallpaper: '/rin_dark.png' },
        'Saber': { sticker: '/fate/saber/dark/saber_dark.png', wallpaper: '/saber_dark.png' },
        'Monika': { sticker: '/ddlc/monika/dark/monika_dark.png', wallpaper: '/monika_dark.png' },
        'Sayori': { sticker: '/ddlc/sayori/dark/sayori_dark.png', wallpaper: '/sayori_dark.png' },
        'Natsuki': { sticker: '/ddlc/natsuki/dark/natsuki_dark.png', wallpaper: '/natsuki_dark.png' },
        'Yuri': { sticker: '/ddlc/yuri/dark/yuri_dark.png', wallpaper: '/yuri_dark.png' },
    };

    const root = document.documentElement;
    
    // Clean theme name (remove known suffixes for better matching)
    const cleanName = themeName
        .replace('Doki Theme ', '')
        .replace(' (Wallpaper)', '')
        .replace(' (Sticker)', '')
        .replace(/ \((Dark|Light)\)$/, '')
        .trim();

    // Fuzzy matching to find the closest asset key
    const assetKey = Object.keys(themeToAssetPath).find(k => k === cleanName || cleanName.includes(k));
    const assets = assetKey ? themeToAssetPath[assetKey] : null;

    if (assets) {
        root.style.setProperty('--dlway-sticker', `url('${STICKER_BASE}${assets.sticker}')`);
        root.style.setProperty('--dlway-wallpaper', `url('${WALLPAPER_BASE}${assets.wallpaper}')`);
        document.body.classList.add('has-theme-wallpaper');
        return true;
    } else {
        // Fallback or Clear
        root.style.setProperty('--dlway-sticker', 'none');
        root.style.setProperty('--dlway-wallpaper', 'none');
        document.body.classList.remove('has-theme-wallpaper');
        return false;
    }
}
