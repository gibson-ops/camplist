import { NativeModules } from 'react-native';
import Constants from 'expo-constants';
import { SQLJSOpenFactory } from '@powersync/adapter-sql-js';
import { PowerSyncDatabase } from '@powersync/react-native';
import type { AppSchema } from '../../schema';
import { createDb, id, powersyncSchema } from './dbCore';

/**
 * The ONLY module that constructs the database. Everything else imports `db` and `id` from here.
 *
 * `db.web.ts` is the browser's variant, which Metro picks automatically when bundling for web.
 *
 * Storage: a real SQLite file through op-sqlite, which survives killing the app. A build made
 * before op-sqlite was added has no native module, so it falls back to SQL.js in memory rather
 * than crashing — handy for an old dev client, never what a release ships.
 */
const hasNativeSqlite = NativeModules.OPSQLite != null;
const DB_FILENAME = 'camplist.db';
const schema = powersyncSchema();

const powersync = hasNativeSqlite
  ? new PowerSyncDatabase({ schema, database: { dbFilename: DB_FILENAME } })
  : new PowerSyncDatabase({ schema, factory: new SQLJSOpenFactory({ dbFilename: DB_FILENAME }) });

const extra = Constants.expoConfig?.extra ?? {};

export const db = createDb(powersync, {
  api: extra.apiUrl as string,
  sync: extra.syncUrl as string,
});

export { id };
export type { AppSchema };
