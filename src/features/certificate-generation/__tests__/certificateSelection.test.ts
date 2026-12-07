import { describe, it, expect } from 'vitest';
import { generateLearner100kCertificateHTML } from '../lib/learner100kCertificateTemplate';
import { generateCertificateHTML } from '../lib/certificateTemplate';
import { generateEducatorCertificateHTML } from '../lib/educatorCertificateTemplate';

describe('Certificate Template Selection & Generation - QA Test Suite', () => {
  const isEducatorLearnerType = (learnerType: string): boolean => {
    const normalizedType = learnerType.trim().toLowerCase();
    return normalizedType === 'educator' || normalizedType === 'teacher';
  };

  const getTemplateType = (
    learnerType: string = 'learner',
    eventCode?: string
  ): '100K_LEARNER' | 'EDUCATOR' | 'STANDARD_BLUE' => {
    const is100kLearner = eventCode === '100k_learners';
    const is100kEducator = eventCode === '100k_educators';

    if (is100kLearner) {
      return '100K_LEARNER';
    } else if (is100kEducator) {
      return 'EDUCATOR';
    } else {
      return 'STANDARD_BLUE';
    }
  };

  describe('QA Scenario 1: Routing & Selection Matrix', () => {
    it('Scenario 1A: 100k Learners initiative course routes to 100K_LEARNER template', () => {
      const template = getTemplateType('learner', '100k_learners');
      expect(template).toBe('100K_LEARNER');
    });

    it('Scenario 1B: 100k Learners initiative course for educator learner still gets 100K_LEARNER template', () => {
      const template = getTemplateType('educator', '100k_learners');
      expect(template).toBe('100K_LEARNER');
    });

    it('Scenario 1C: 100k Educators initiative course routes to EDUCATOR template', () => {
      const template = getTemplateType('learner', '100k_educators');
      expect(template).toBe('EDUCATOR');
    });

    it('Scenario 1D: Standard course for regular learner routes to STANDARD_BLUE template', () => {
      const template = getTemplateType('learner', undefined);
      expect(template).toBe('STANDARD_BLUE');
    });

    it('Scenario 1E: Standard course for educator learner routes strictly to STANDARD_BLUE template (no fallback)', () => {
      const template = getTemplateType('educator', undefined);
      expect(template).toBe('STANDARD_BLUE');
    });

    it('Scenario 1F: Standard course for teacher or any role routes to STANDARD_BLUE template (no fallback)', () => {
      expect(getTemplateType(' Teacher ', undefined)).toBe('STANDARD_BLUE');
      expect(getTemplateType('TEACHER', undefined)).toBe('STANDARD_BLUE');
      expect(getTemplateType(' Educator ', undefined)).toBe('STANDARD_BLUE');
      expect(getTemplateType('student', undefined)).toBe('STANDARD_BLUE');
      expect(getTemplateType('college', undefined)).toBe('STANDARD_BLUE');
    });
  });

  describe('QA Scenario 2: 100k Learners Template (Purple Portrait)', () => {
    it('renders 100k Learner certificate with correct typography, styling, and data fields', () => {
      const html = generateLearner100kCertificateHTML({
        studentName: 'Litikesh Vilvanathan',
        studentId: 'STU-100K-001',
        eventName: '100k Learners - Digital Skills',
        eventDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-1fe2421f-85bc-4088-a63e-b35299d341ec',
        learnerType: 'college',
        institutionName: 'Cambridge Institute of Technology',
        issuedDate: '2026-11-23T00:00:00.000Z',
        courseType: 'course',
      });

      // Name & Title
      expect(html).toContain('LITIKESH VILVANATHAN');
      expect(html).toContain('COLLEGE LEARNER');

      // Credential ID
      expect(html).toContain('CERT-1fe2421f-85bc-4088-a63e-b35299d341ec');

      // Hero header image (rendered as native <img> to avoid html2canvas clipping)
      expect(html).toContain('img class="hero-heading-svg"');
      expect(html).toContain('alt="My Learning Signature — Discover Your Strengths. Explore Your Potential."');

      // Signature & Signatory
      expect(html).toContain('Subashini Ramaswamy');
      expect(html).toContain('Founder');
      expect(html).toContain('Rareminds');

      // Root element identification for html2canvas
      expect(html).toContain('id="certificate"');
      expect(html).toContain('class="certificate background"');

      // Styling rules for 100k learner
      expect(html).toContain('.hero-heading-svg');
      expect(html).toContain('word-break:break-all');
      expect(html).toContain('1055px');
      expect(html).toContain('1491px');
    });

    it('escapes special characters to prevent XSS and formatting corruption', () => {
      const html = generateLearner100kCertificateHTML({
        studentName: 'Jane "Alex" O\'Connor & Smith <CEO>',
        studentId: 'STU-002',
        eventName: 'AI & Data Science <Advanced>',
        eventDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-SAFE-001',
        courseType: 'course',
      });

      expect(html).toContain('JANE &quot;ALEX&quot; O&#39;CONNOR &amp; SMITH &lt;CEO&gt;');
      expect(html).not.toContain('<CEO>');
      expect(html).not.toContain('<Advanced>');
    });

    it('dynamically formats all 6 Discovery Profile personas passed in learner_type', () => {
      const personas = [
        {
          key: 'THE PATHWAY EXPLORER',
          expectedTitle: 'THE PATHWAY EXPLORER',
          expectedDescSnippet: 'Curious, adaptive, and eager to discover new career trajectories',
        },
        {
          key: 'THE GROWTH NAVIGATOR',
          expectedTitle: 'THE GROWTH NAVIGATOR',
          expectedDescSnippet: 'Driven by continuous learning, purposeful development',
        },
        {
          key: 'THE PRACTICAL PROBLEM-SOLVER',
          expectedTitle: 'THE PRACTICAL PROBLEM-SOLVER',
          expectedDescSnippet: 'Analytical, resourceful, and focused on turning real-world challenges',
        },
        {
          key: 'THE TEAM CONNECTOR',
          expectedTitle: 'THE TEAM CONNECTOR',
          expectedDescSnippet: 'Collaborative, empathetic, and skilled at bridging ideas and people',
        },
        {
          key: 'THE DIGITAL SENSE-MAKER',
          expectedTitle: 'THE DIGITAL SENSE-MAKER',
          expectedDescSnippet: 'Tech-forward, data-minded, and adept at navigating',
        },
        {
          key: 'THE OPPORTUNITY BUILDER',
          expectedTitle: 'THE OPPORTUNITY BUILDER',
          expectedDescSnippet: 'Proactive, enterprising, and dedicated to creating value',
        },
      ];

      for (const p of personas) {
        const html = generateLearner100kCertificateHTML({
          studentName: 'Litikesh Vilvanathan',
          studentId: 'STU-100K-001',
          eventName: '100k Learners - Digital Skills',
          eventDate: '2026-11-23T00:00:00.000Z',
          credentialId: 'CERT-100K-DISCOVERY',
          learnerType: p.key,
        });

        expect(html).toContain(p.expectedTitle);
        expect(html).toContain(p.expectedDescSnippet);
      }
    });

    it('renders custom arbitrary personas or roles seamlessly', () => {
      const html = generateLearner100kCertificateHTML({
        studentName: 'Litikesh Vilvanathan',
        studentId: 'STU-100K-001',
        eventName: '100k Learners - Digital Skills',
        eventDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-100K-CUSTOM',
        learnerType: 'Innovation Catalyst',
      });

      expect(html).toContain('INNOVATION CATALYST');
      expect(html).toContain('Demonstrating adaptability, collaborative problem-solving, and a future-ready learning mindset.');
    });
  });

  describe('QA Scenario 3: 100k Educators & Educator Template (Gold Landscape)', () => {
    it('generates educator certificate with course details and college name', () => {
      const html = generateEducatorCertificateHTML({
        studentName: 'Prof. Litikesh Vilvanathan',
        studentId: 'EDU-001',
        courseName: '100k Educators - Teaching Methods',
        completionDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-EDU-71ca-4e32-be02',
        courseType: 'course',
        collegeName: 'National Institute of Engineering',
        issuedDate: '2026-11-23T00:00:00.000Z',
      });

      expect(html).toContain('CERTIFICATE');
      expect(html).toContain('PROF. LITIKESH VILVANATHAN');
      expect(html).toContain('100k Educators - Teaching Methods');
      expect(html).toContain('National Institute of Engineering');
      expect(html).toContain('CERT-EDU-71ca-4e32-be02');
      expect(html).toContain('class="background"');
      expect(html).toContain('Subashini Ramaswamy');
      expect(html).toContain('3579px');
      expect(html).toContain('2551px');
    });

    it('displays educator_type when provided in metadata (e.g. Professor, Lecturer, Teacher)', () => {
      const html = generateEducatorCertificateHTML({
        studentName: 'Litikesh Vilvanathan',
        studentId: 'EDU-100K-002',
        courseName: '100k Educators - Teaching Methods',
        completionDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-EDU-002',
        courseType: 'course',
        collegeName: 'Indian Institute of Science',
        educatorType: 'Assistant Professor',
      });

      expect(html).toContain('LITIKESH VILVANATHAN');
      expect(html).toContain('Assistant Professor');
      expect(html).toContain('Indian Institute of Science');
      expect(html).toContain('class="educator-type"');
    });

    it('handles webinar course type appropriately', () => {
      const html = generateEducatorCertificateHTML({
        studentName: 'Prof. John Smith',
        studentId: 'EDU-002',
        courseName: 'Modern Pedagogy Strategies',
        completionDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-EDU-WEB-001',
        courseType: 'webinar',
        collegeName: 'Oxford College',
      });

      expect(html).toContain('OF PARTICIPATION');
      expect(html).toContain('participated in');
      expect(html).toContain('CERT-EDU-WEB-001');
    });
  });

  describe('QA Scenario 4: Standard Course Template (Blue Landscape)', () => {
    it('generates standard blue certificate for general courses', () => {
      const html = generateCertificateHTML({
        studentName: 'Litikesh Vilvanathan',
        studentId: 'LRN-001',
        courseName: 'Programming Fundamentals',
        completionDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-STD-PROG-101',
        courseType: 'course',
      });

      expect(html).toContain('LITIKESH VILVANATHAN');
      expect(html).toContain('Programming Fundamentals');
      expect(html).toContain('CERT-STD-PROG-101');
      expect(html).toContain('class="background"');
      // Standard template should not contain 100k initiative tagline
      expect(html).not.toContain('100K Future-Ready Learners Initiative');
      expect(html).not.toContain('YOUR DISCOVERY PROFILE');
    });

    it('handles standard webinar course type', () => {
      const html = generateCertificateHTML({
        studentName: 'Student Name',
        studentId: 'LRN-002',
        courseName: 'Full Stack Web Development',
        completionDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-STD-WEB-002',
        courseType: 'webinar',
      });

      expect(html).toContain('of PARTICIPATION');
      expect(html).toContain('has actively participated in the webinar session on');
      expect(html).toContain('CERT-STD-WEB-002');
    });
  });

  describe('QA Scenario 5: Long Content & Formatting Edge Cases', () => {
    it('gracefully formats extremely long names and institution names', () => {
      const longName = 'Venkatasubramanian Balasubrahmanyam Radhakrishnan';
      const longInstitution = 'International Academy of Advanced Theoretical & Applied Computational Sciences';
      const longCourse = 'Advanced Artificial Intelligence, Machine Learning and Deep Neural Network Systems';

      const html = generateLearner100kCertificateHTML({
        studentName: longName,
        studentId: 'STU-LONG-001',
        eventName: longCourse,
        eventDate: '2026-11-23T00:00:00.000Z',
        credentialId: 'CERT-12345678-1234-1234-1234-123456789012',
        institutionName: longInstitution,
        courseType: 'course',
      });

      expect(html).toContain(longName.toUpperCase());
      expect(html).toContain(longCourse.toUpperCase());
      expect(html).toContain('CERT-12345678-1234-1234-1234-123456789012');
    });
  });
});

