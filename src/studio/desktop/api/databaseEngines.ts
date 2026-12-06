/** The engines the desktop's database connector speaks (database.ts). The web's catalog (`DESKTOP_ENGINES`, components/studio/datahub/database/engineMeta.ts) must list the same ones: a test holds them together. */
export const SUPPORTED_ENGINES = ['postgres', 'redshift', 'mysql', 'sqlite'] as const;
