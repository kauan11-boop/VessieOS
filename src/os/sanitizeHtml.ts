import DOMPurify from 'dompurify';

/**
 * Sanitização de HTML de documentos editáveis (editores rich-text que
 * persistem em localStorage e são recarregados via innerHTML).
 *
 * Usa DOMPurify (allowlist mantida pela comunidade) em vez de blocklist
 * manual — resistente a mXSS em SVG/MathML. Tags ativas/extras além do
 * perfil HTML padrão são proibidas explicitamente; formatação de texto
 * (b/i/font/cores do execCommand) continua funcionando.
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'style', 'form', 'input', 'button', 'select', 'textarea',
      'audio', 'video', 'source', 'track', 'iframe', 'object', 'embed',
      'base', 'link', 'meta', 'title', 'frame', 'frameset', 'applet',
    ],
  });
}
