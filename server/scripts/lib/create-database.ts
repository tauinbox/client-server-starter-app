import { DataSource, type DataSourceOptions } from 'typeorm';

/**
 * Creates the database `name` on the server of the administrator connection
 * `admin` when it does not exist. Returns true when it created the database.
 */
export async function createDatabaseIfMissing(
  name: string,
  admin: DataSourceOptions
): Promise<boolean> {
  const server = new DataSource(admin);

  await server.initialize();

  const exists = async () => {
    const found = await server.query<unknown[]>(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name]
    );

    return found.length > 0;
  };

  try {
    if (await exists()) {
      return false;
    }

    try {
      // An identifier cannot be a parameter; the double quotes are escaped.
      await server.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`);
    } catch (error) {
      // A second run can create it between the check and the statement.
      if (await exists()) {
        return false;
      }

      throw error;
    }

    return true;
  } finally {
    await server.destroy();
  }
}
