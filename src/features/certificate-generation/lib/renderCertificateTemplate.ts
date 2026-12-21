/** A certificate design loaded from the database. */
export interface CertificateTemplate {
  id: string;
  code: string;
  version: number;
  html_template: string;
  /** Wording per course type, e.g. { webinar: { certificate_type: 'OF PARTICIPATION' } }. */
  labels: Partial<Record<'course' | 'webinar', Record<string, string>>>;
  width: number;
  height: number;
}

export interface CertificateValues {
  learnerName: string;
  learnerId: string;
  courseName: string;
  completionDate: string;
  issueDate: string;
  credentialId: string;
  courseType: 'course' | 'webinar';
  collegeName?: string;
}

// Allowlists: anything not named here makes the template invalid.
const ALLOWED_TAGS = new Set(('html head body title meta link style div section header main footer '
  + 'p span strong em b i br h1 h2 h3 h4 h5 h6 img').split(' '));
const ALLOWED_ATTRIBUTES = new Set('class id style lang charset name content alt width height rel aria-hidden'.split(' '));
const FONT_STYLESHEET = /^https:\/\/fonts\.googleapis\.com\//;
const IMAGE_SOURCE = /^(\{\{base_url\}\}\/|data:image\/(png|jpeg|webp|svg\+xml)[;,])/;
// CSS that can load other files. Backslashes are refused because CSS escapes can hide these words.
const UNSAFE_CSS = /@import|url\s*\(|image(-set)?\s*\(|src\s*\(|\\|\{\{/i;

/** The browser puts this HTML into the page, so only plain layout, styles and our own images are accepted. */
function isSafeTemplate(html: string): boolean {
  // DOMParser builds an inert document: nothing runs or loads while we inspect it.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!doc.querySelector('.background')) return false; // the element the image is made from

  return Array.from(doc.querySelectorAll('*')).every(element => {
    const tag = element.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return false;
    if (tag === 'style' && UNSAFE_CSS.test(element.textContent ?? '')) return false;
    return Array.from(element.attributes).every(({ name, value }) => {
      if (name === 'src') return tag === 'img' && IMAGE_SOURCE.test(value);
      // A placeholder here would send learner details to Google.
      if (name === 'href') return tag === 'link' && FONT_STYLESHEET.test(value) && !value.includes('{{');
      if (name === 'http-equiv') return value === 'X-UA-Compatible';
      if (name === 'style') return !UNSAFE_CSS.test(value);
      return ALLOWED_ATTRIBUTES.has(name);
    });
  });
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, char => HTML_ESCAPES[char]);

const formatDate = (date: string): string =>
  new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

/**
 * Fill a template's {{placeholders}} with escaped values.
 * Returns null when the template is unsafe or uses a placeholder we have no value for.
 */
export function renderCertificateTemplate(
  template: CertificateTemplate, values: CertificateValues, baseUrl: string,
): string | null {
  if (!isSafeTemplate(template.html_template)) return null;

  const placeholders = new Map<string, string>(Object.entries({
    ...template.labels?.[values.courseType],
    base_url: baseUrl,
    learner_name: values.learnerName,
    learner_name_upper: values.learnerName.toUpperCase(),
    learner_id: values.learnerId,
    course_name: values.courseName,
    completion_date: formatDate(values.completionDate),
    issue_date: formatDate(values.issueDate),
    credential_id: values.credentialId,
    college_name: values.collegeName || 'Rareminds Skill Ecosystem',
  }));

  let complete = true;
  const fill = (filled: Map<string, string>) => template.html_template.replace(/\{\{([^{}]*)\}\}/g, (_match, name: string) => {
    const value = filled.get(name);
    if (typeof value !== 'string') { complete = false; return ''; }
    return escapeHtml(value);
  });
  const html = fill(placeholders);
  // Checked again with the learner's details filled in: escaping stops quotes and tags, but a value in an
  // attribute written without quotes (class={{learner_name}}) could still add attributes such as onmouseover.
  // {{base_url}} stays in place for this check, as image addresses must start with it.
  const filledForCheck = fill(new Map([...placeholders, ['base_url', '{{base_url}}']]));
  return complete && isSafeTemplate(filledForCheck) ? html : null;
}
