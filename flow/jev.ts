// Model IDs may include a namespace (for example ~typesafe/jev-latest).
export function isJevModel(id: string): boolean {
  return typeof id === 'string' && /^(?:[^\s,/]+\/)*~?jev(?:-[^\s,/]+)?$/i.test(id);
}

export function isJevProvider(provider: string): boolean {
  return typeof provider === 'string' && /^[\w.-]+$/.test(provider) && !/^(?:local|llama\.cpp)$/i.test(provider);
}
