import { describe, expect, it } from 'vitest';
import { renderCertificateTemplate, type CertificateTemplate } from '../renderCertificateTemplate';

const template = (body: string, labels: CertificateTemplate['labels'] = {}): CertificateTemplate => ({
  id: 't', code: 'test', version: 1, width: 100, height: 100, labels,
  html_template: `<div class="background">${body}</div>`,
});
const values = {
  learnerName: 'Asha', learnerId: 'L-1', courseName: 'Course', credentialId: 'CERT-1', courseType: 'course' as const,
  completionDate: '2026-12-01T10:00:00.000Z', issueDate: '2026-12-10T10:00:00.000Z',
};
const render = (body: string, overrides = {}) =>
  renderCertificateTemplate(template(body), { ...values, ...overrides }, 'https://app.example');

describe('renderCertificateTemplate', () => {
  it('shows learner text as text, never as HTML', () => {
    const html = render('<p>{{learner_name}}</p>', { learnerName: '<img src=x onerror=alert(1)>' });
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
  });

  it('inserts values literally, without treating $ or {{ }} inside them as special', () => {
    expect(render('<p>{{course_name}}</p>', { courseName: "$& $1 {{learner_id}}" }))
      .toContain('$&amp; $1 {{learner_id}}');
  });

  it('uses the wording for the course type', () => {
    const labels = { course: { date_label: 'completed on' }, webinar: { date_label: 'conducted on' } };
    const html = (courseType: 'course' | 'webinar') =>
      renderCertificateTemplate(template('{{date_label}}', labels), { ...values, courseType }, '');
    expect(html('course')).toContain('completed on');
    expect(html('webinar')).toContain('conducted on');
  });

  it.each(['{{email}}', '{{constructor}}', '{{date_label}}', '{{}}'])('rejects a placeholder it has no value for: %s', body => {
    expect(render(body)).toBeNull();
  });

  it.each([
    ['our own image', '<img src="{{base_url}}/assets/a.png">'],
    ['an embedded image', '<img src="data:image/png;base64,AAAA">'],
    ['Google Fonts', '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Poppins">'],
  ])('accepts %s', (_name, body) => {
    expect(render(body)).not.toBeNull();
  });

  it.each([
    ['script', '<script>alert(1)</script>'],
    ['event handler', '<img src="{{base_url}}/a.png" onerror="alert(1)">'],
    ['upper-case event handler', '<p OnClick="alert(1)">x</p>'],
    ['svg', '<svg onload="alert(1)"></svg>'],
    ['iframe', '<iframe src="{{base_url}}/"></iframe>'],
    ['form', '<form action="https://evil.example"></form>'],
    ['base tag', '<base href="https://evil.example/">'],
    ['link element with a javascript: address', '<a href="javascript:alert(1)">x</a>'],
    ['image from another site', '<img src="https://evil.example/a.png">'],
    ['image address that only starts like ours', '<img src="{{base_url}}.evil.example/a.png">'],
    ['srcset', '<img srcset="https://evil.example/a.png 1x">'],
    ['stylesheet from another site', '<link rel="stylesheet" href="https://evil.example/a.css">'],
    ['font address that only starts like Google', '<link rel="stylesheet" href="https://fonts.googleapis.com.evil.example/">'],
    ['page redirect', '<meta http-equiv="refresh" content="0;url=https://evil.example">'],
    ['CSS import', '<style>@import "https://evil.example/a.css";</style>'],
    ['CSS url()', '<p style="background:url(https://evil.example/a.png)">x</p>'],
    ['CSS url() hidden with an escape', '<style>p{background:\\75rl(https://evil.example/a.png)}</style>'],
    ['learner text inside CSS', '<style>p{color:{{learner_name}}}</style>'],
  ])('rejects %s', (_name, body) => {
    expect(render(body)).toBeNull();
  });

  it.each([
    ['class', '<p class={{learner_name}}>x</p>'],
    ['alt', '<img src="{{base_url}}/a.png" alt={{course_name}}>'],
  ])('refuses learner text that would add attributes through an unquoted %s', (_name, body) => {
    expect(render(body, { learnerName: 'x onmouseover=alert(1)', courseName: 'x onerror=alert(1)' })).toBeNull();
  });

  it('still shows learner text in quoted attributes and our images once filled in', () => {
    const html = render('<img src="{{base_url}}/a.png" alt="{{course_name}}"><p class="{{learner_id}}">x</p>',
      { courseName: 'x onerror=alert(1)' });
    expect(html).toContain('src="https://app.example/a.png"');
    expect(html).toContain('alt="x onerror=alert(1)"');
  });

  it('never sends learner details to Google Fonts', () => {
    expect(render('<link rel="stylesheet" href="https://fonts.googleapis.com/css?family={{learner_name}}">')).toBeNull();
  });

  it('rejects a design without the .background element the image is made from', () => {
    expect(renderCertificateTemplate({ ...template(''), html_template: '<div>x</div>' }, values, '')).toBeNull();
  });
});
