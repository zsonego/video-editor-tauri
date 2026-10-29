// Patch the latest in-memory XML instead of replacing it with an older IPC
// response, which could discard edits completed while the rename was saving.
export function renameCachedProjectTemplate(xmlContent, name, Parser = globalThis.DOMParser, Serializer = globalThis.XMLSerializer) {
  if (!xmlContent) return xmlContent;
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('工程 XML 无效');
  const root = xml.documentElement;
  const template = root?.tagName === 'template' ? root : Array.from(root?.children || []).find((node) => node.tagName === 'template');
  if (!template) throw new Error('工程 XML 缺少 template 节点');
  template.setAttribute('name', name);
  return new Serializer().serializeToString(xml);
}
