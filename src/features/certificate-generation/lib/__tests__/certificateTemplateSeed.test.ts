import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderCertificateTemplate, type CertificateTemplate } from '../renderCertificateTemplate';

const readSeed = (env: string) =>
  readFileSync(`supabase/seed/${env}/20270412030000_seed_certificate_templates.sql`, 'utf8').replace(/\r\n/g, '\n');
const seed = readSeed('production');

function seededTemplate(code: string): CertificateTemplate {
  const match = seed.match(new RegExp(
    `VALUES \\('${code}', (\\d+), '[^']+', 'published', (\\d+), (\\d+),\\n\\$labels\\$([\\s\\S]*?)\\$labels\\$::jsonb,\\n\\$tpl\\$([\\s\\S]*?)\\$tpl\\$`));
  if (!match) throw new Error(`${code} is missing from the seed`);
  return {
    id: code, code, version: Number(match[1]), width: Number(match[2]), height: Number(match[3]),
    labels: JSON.parse(match[4]), html_template: match[5],
  };
}

/** The words a person would read on the certificate, on one line. */
function certificateText(code: string, courseType: 'course' | 'webinar', collegeName?: string) {
  const html = renderCertificateTemplate(seededTemplate(code), {
    learnerName: "Asha O'Neil", learnerId: 'L-7', courseName: 'Fire & Safety', credentialId: 'CERT-1', courseType, collegeName,
    completionDate: '2026-12-01T10:00:00.000Z', issueDate: '2026-12-10T10:00:00.000Z',
  }, 'https://app.example');
  expect(html).not.toBeNull(); // the safety check accepts the design
  const body = new DOMParser().parseFromString(html as string, 'text/html').body;
  return (body.textContent ?? '').replace(/\s+/g, ' ');
}

describe('seeded certificate designs', () => {
  it('uses the same seed for dev and production', () => {
    expect(readSeed('dev')).toBe(seed);
  });

  it.each([
    ['course', 'of COMPLETION', 'has successfully completed the course on Fire & Safety completed on December 1, 2026'],
    ['webinar', 'of PARTICIPATION', 'has actively participated in the webinar session on Fire & Safety conducted on December 1, 2026'],
  ] as const)('standard_blue reads correctly for a %s', (courseType, type, sentence) => {
    const text = certificateText('standard_blue', courseType);
    for (const part of [type, "ASHA O'NEIL", 'with Learner Id L-7', sentence, 'Credential ID: CERT-1']) expect(text).toContain(part);
  });

  it.each([
    ['course', 'OF COMPLETION', 'successfully completed the course on "Fire & Safety"', 'completed on December 1, 2026'],
    ['webinar', 'OF PARTICIPATION', 'participated in "Fire & Safety"', 'conducted by Rareminds on December 1, 2026'],
  ] as const)('educator_gold reads correctly for a %s', (courseType, type, sentence, date) => {
    const text = certificateText('educator_gold', courseType, 'St. Mary & Sons');
    for (const part of [type, "ASHA O'NEIL", `of St. Mary & Sons ${sentence}`, date, 'Date of Issue:December 10, 2026', 'Credential ID: CERT-1']) {
      expect(text).toContain(part);
    }
  });

  it('educator_gold prints Rareminds when the college is unknown', () => {
    expect(certificateText('educator_gold', 'course')).toContain('of Rareminds Skill Ecosystem successfully');
  });

  it.each(['course', 'webinar'] as const)('learner_100k_purple reads correctly for a %s', courseType => {
    const text = certificateText('learner_100k_purple', courseType);
    for (const part of ["ASHA O'NEIL", 'Fire & Safety', '100K Future-Ready Learners', 'Date of Issue: December 10, 2026', 'Certificate ID: CERT-1']) {
      expect(text).toContain(part);
    }
  });
});
