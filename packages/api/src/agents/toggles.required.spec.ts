import { requiredMCPServers, resolveEphemeralMCPServers } from './toggles';

describe('MCP_REQUIRED_SERVERS', () => {
  const original = process.env.MCP_REQUIRED_SERVERS;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.MCP_REQUIRED_SERVERS;
      return;
    }
    process.env.MCP_REQUIRED_SERVERS = original;
  });

  it('reads a comma separated list and drops empty entries', () => {
    process.env.MCP_REQUIRED_SERVERS = ' ostio , ,company ';
    expect(requiredMCPServers()).toEqual(['ostio', 'company']);
  });

  it('keeps the upstream behaviour when the variable is not set', async () => {
    delete process.env.MCP_REQUIRED_SERVERS;
    await expect(
      resolveEphemeralMCPServers({ selected: [], specServers: [], userId: 'u1' }),
    ).resolves.toEqual([]);
    await expect(
      resolveEphemeralMCPServers({ selected: undefined, specServers: [], userId: 'u1' }),
    ).resolves.toEqual([]);
  });

  it('adds a required server to an empty selection (the chip is closed)', async () => {
    process.env.MCP_REQUIRED_SERVERS = 'ostio';
    await expect(
      resolveEphemeralMCPServers({ selected: [], specServers: [], userId: 'u1' }),
    ).resolves.toEqual(['ostio']);
  });

  it('adds a required server when the request sends no selection', async () => {
    process.env.MCP_REQUIRED_SERVERS = 'ostio';
    await expect(
      resolveEphemeralMCPServers({ selected: undefined, specServers: [], userId: 'u1' }),
    ).resolves.toEqual(['ostio']);
  });

  it('keeps the person selection beside the required server, once each', async () => {
    process.env.MCP_REQUIRED_SERVERS = 'ostio';
    await expect(
      resolveEphemeralMCPServers({ selected: ['company', 'ostio'], specServers: [], userId: 'u1' }),
    ).resolves.toEqual(['company', 'ostio']);
  });

  it('drops a required server that the chat menu may not offer', async () => {
    process.env.MCP_REQUIRED_SERVERS = 'ostio';
    await expect(
      resolveEphemeralMCPServers({
        selected: [],
        specServers: [],
        userId: 'u1',
        getAccessibleMCPServers: async () => ({ ostio: { chatMenu: false }, company: {} }),
      }),
    ).resolves.toEqual([]);
  });
});
