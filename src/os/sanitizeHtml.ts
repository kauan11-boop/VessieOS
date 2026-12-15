/**
 * Sanitização mínima para HTML de documentos editáveis (editores rich-text que
 * persistem em localStorage e são recarregados via innerHTML).
 *
 * O conteúdo é do próprio usuário neste navegador, mas o HTML pode vir de
 * importação/colar de fontes externas — então removemos, ao carregar:
 * - elementos executáveis/ativos: script, style, iframe, object, embed, form,
 *   link, meta, base, title, noscript, template, svg/math com handlers;
 * - atributos on* (handlers) e href/src/xlink:href com esquema javascript:/data:text/html;
 * - comentários (podem esconder payloads condicionais).
 * Tags de formatação de texto e estrutura são preservadas. Sem dependências.
 */
const BLOCKED_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta',
  'base', 'title', 'noscript', 'template', 'frame', 'frameset', 'applet',
  'audio', 'video', 'source', 'track', 'input', 'button', 'select', 'textarea',
]);

export function sanitizeHtml(html: string): string {
  if (!html) return '';
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return '';
  }
  const walk = (node: Node): void => {
    const children = [...node.childNodes];
    for (const child of children) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.parentNode?.removeChild(child);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (BLOCKED_TAGS.has(tag) || tag.includes(':')) {
        el.parentNode?.removeChild(el);
        continue;
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim().toLowerCase();
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name);
        } else if (
          (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action' || name === 'formaction')
          && (value.startsWith('javascript:') || value.startsWith('data:text/html') || value.startsWith('vbscript:'))
        ) {
          el.removeAttribute(attr.name);
        } else if (name === 'style' && /expression\s*\(|javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
      walk(el);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
