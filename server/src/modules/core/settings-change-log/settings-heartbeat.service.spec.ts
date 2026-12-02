import { Logger } from '@nestjs/common';
import { ShutdownWaitService } from '../shutdown-wait.service';
import { SettingsHeartbeatService } from './settings-heartbeat.service';

function setup({
  writesSettings,
  locked = true
}: {
  writesSettings: boolean;
  locked?: boolean;
}) {
  const transaction = jest.fn(
    (work: (manager: { query: () => Promise<unknown> }) => unknown) =>
      work({ query: () => Promise.resolve([{ locked }]) })
  );
  const query = jest.fn(() => Promise.resolve([]));

  return {
    transaction,
    query,
    service: new SettingsHeartbeatService(
      // @ts-expect-error partial mocks: `transaction` of the regional source, `query` of the settings source
      { transaction },
      { query },
      { writesSettings },
      new ShutdownWaitService()
    )
  };
}

describe('SettingsHeartbeatService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('writes the heartbeat on the home pool', async () => {
    const { service, query } = setup({ writesSettings: true });

    await service.beat();

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('writes nothing on the pool of another region, whose settings are read only', async () => {
    const { service, query, transaction } = setup({ writesSettings: false });

    await service.beat();

    expect(query).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('skips the write while another node of the pool does it', async () => {
    const { service, query } = setup({ writesSettings: true, locked: false });

    await service.beat();

    expect(query).not.toHaveBeenCalled();
  });

  it('logs a failed write and does not throw', async () => {
    const { service, query } = setup({ writesSettings: true });
    const failure = new Error('the settings database is down');
    const logged = jest.spyOn(Logger.prototype, 'error').mockReturnValue();

    query.mockRejectedValueOnce(failure);
    await service.beat();

    expect(logged).toHaveBeenCalledWith('Settings heartbeat failed', failure);
  });
});
