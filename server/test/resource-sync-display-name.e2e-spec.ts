import { Controller, INestApplication, SetMetadata } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { settingsDataSourceOf } from './settings-data-source';
import { CoreModule } from '../src/modules/core/core.module';
import { RESOURCE_METADATA_KEY } from '../src/modules/auth/decorators/register-resource.decorator';
import { Permission } from '../src/modules/auth/entities/permission.entity';
import { Resource } from '../src/modules/auth/entities/resource.entity';
import { ResourceSyncService } from '../src/modules/auth/services/resource-sync.service';

// The startup sync owns the action lists of a resource; the display name is
// an admin field and survives a restart.
// Runs only when DB_HOST is set: CI provides Postgres, a bare local run skips.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Startup sync of an edited resource (e2e)', () => {
  const stamp = Date.now();
  const name = `sync-display-name-${stamp}`;
  const undeclared = `sync-undeclared-${stamp}`;

  // `RegisterResource` takes only the names of the real resources.
  @SetMetadata(RESOURCE_METADATA_KEY, {
    name,
    subject: `SyncDisplayName${stamp}`,
    displayName: 'Declared name',
    description: 'Declared description',
    actions: ['read'],
    conditionalActions: []
  })
  @Controller()
  class SyncProbeController {}

  let app: INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    dataSource = settingsDataSourceOf(app);

    const discovery = app.get(DiscoveryService);
    const controllers = discovery.getControllers();

    jest
      .spyOn(discovery, 'getControllers')
      .mockReturnValue([
        ...controllers,
        new InstanceWrapper({ metatype: SyncProbeController })
      ]);
  }, 60000);

  afterAll(async () => {
    if (dataSource) {
      const resource = await dataSource
        .getRepository(Resource)
        .findOneBy({ name });

      if (resource) {
        await dataSource
          .getRepository(Permission)
          .delete({ resourceId: resource.id });
        await dataSource.getRepository(Resource).delete({ id: resource.id });
      }

      await dataSource.getRepository(Resource).delete({ name: undeclared });
    }

    await app?.close();
  });

  it('keeps the display name and the description that an admin edited', async () => {
    const sync = app.get(ResourceSyncService);
    const resources = dataSource.getRepository(Resource);

    await sync.onApplicationBootstrap();
    const created = await resources.findOneByOrFail({ name });

    expect(created.displayName).toBe('Declared name');

    await resources.update(
      { id: created.id },
      { displayName: 'Edited name', description: 'Edited description' }
    );
    await sync.onApplicationBootstrap();

    const synced = await resources.findOneByOrFail({ name });

    expect(synced).toEqual(
      expect.objectContaining({
        displayName: 'Edited name',
        description: 'Edited description',
        actionNames: ['read']
      })
    );
  });

  it('orphans no resource that the build does not declare', async () => {
    const resources = dataSource.getRepository(Resource);
    const { id } = await resources.save({
      name: undeclared,
      subject: `SyncUndeclared${stamp}`,
      displayName: 'Undeclared'
    });

    await app.get(ResourceSyncService).onApplicationBootstrap();

    await expect(resources.findOneByOrFail({ id })).resolves.toMatchObject({
      isOrphaned: false
    });
  });
});
