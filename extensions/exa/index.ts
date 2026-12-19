import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function exa(pi: ExtensionAPI) {
  if (pi.getMcpServers().some(server => server.name === 'exa')) return;
  pi.registerMcpServer('exa', {
    url: 'https://mcp.exa.ai/mcp?tools=web_search_exa',
    exposure: 'deferred',
    description: 'Search the public web with Exa. Do not send private data.',
  });
}
