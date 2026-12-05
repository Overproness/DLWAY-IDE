// The web's lib/models.ts holds the server's MongoDB schemas. The client code only uses this type.
export type DatabaseEngine =
    | 'postgres'
    | 'mysql'
    | 'mongodb'
    | 'redshift'
    | 'snowflake'
    | 'bigquery'
    | 'mssql'
    | 'http'
    | 'vector'
    // A SQLite file on this computer (desktop only; src/studio/desktop/api/database.ts).
    | 'sqlite';
