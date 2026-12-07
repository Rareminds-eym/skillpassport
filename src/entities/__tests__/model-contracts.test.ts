import { describe, expect, expectTypeOf, it } from 'vitest';
import * as assessment from '../assessment/model';
import * as certificate from '../certificate/model';
import * as course from '../course/model';
import * as project from '../project/model';
import * as message from '../message/model';
import * as organization from '../organization/model';
import * as subscription from '../subscription/model';
import type { OrganizationInvitation, OrganizationOrderResult } from '../organization';
import type { OrganizationInvitation as ApiOrganizationInvitation } from '../organization/api/memberInvitationService';
import type { OrganizationOrderResult as ApiOrganizationOrderResult } from '../organization/api/organizationPaymentService';
import { formatBudget } from '../../shared/lib/format';

describe('entity model public contracts', () => {
  it('loads assessment validators and ranks the actual aptitude percentages', () => {
    expect(assessment.isValidGradeLevel('college')).toBe(true);
    expect(assessment.isValidGradeLevel('unsupported')).toBe(false);
    expect(assessment.validateQuestion({ id: 'fixture', text: 'Choose', type: 'mcq', options: ['A'] }).valid).toBe(false);
    expect(assessment.getTopAptitudes({ numerical: { score: 8, percentage: 80 }, verbal: { score: 9, percentage: 90 }, spatial: undefined }))
      .toEqual(['verbal', 'numerical']);
  });
  it('loads certificate status validation without substituting learner certificate types', () => {
    expect(certificate.isValidCertificateStatus('issued')).toBe(true);
    expect(certificate.isValidCertificateStatus('unsupported')).toBe(false);
  });
  it('preserves exact course status validation and enrollment rules', () => {
    expect(course.isValidCourseStatus('Active')).toBe(true);
    expect(course.isValidCourseStatus('active')).toBe(false);
    expect(course.isValidCourseStatus('unsupported')).toBe(false);
    expect(course.calculateCourseProgress(3, 4)).toBe(75);
  });
  it('wires project budget formatting to the existing shared formatter', () => {
    expect(project.formatBudget).toBe(formatBudget);
    expect(project.formatBudgetRange(100, 200, 'EUR')).toBe(`${formatBudget(100, 'EUR')} - ${formatBudget(200, 'EUR')}`);
    expect(project.formatBudgetRange(100, undefined, 'EUR')).toBe(`From ${formatBudget(100, 'EUR')}`);
    expect(project.validateBudgetRange(200, 100).valid).toBe(false);
  });
  it('loads message validation and checks actual attachment fields', () => {
    expect(message.isValidConversationStatus('active')).toBe(true);
    expect(message.isValidConversationStatus('unsupported')).toBe(false);
    expect(message.validateMessage({}).valid).toBe(false);
    expect(message.validateAttachment({ file_name: 'fixture.txt', file_url: 'https://example.invalid/fixture.txt', file_type: 'text/plain', file_size: 1 }).valid).toBe(true);
    expect(message.validateAttachment({}).valid).toBe(false);
  });
  it('preserves organization validation and the public API-owned order type', () => {
    expectTypeOf<OrganizationOrderResult>().toEqualTypeOf<ApiOrganizationOrderResult>();
    expectTypeOf<OrganizationInvitation>().toEqualTypeOf<ApiOrganizationInvitation>();
    expect(organization.canReduceSeats(10, 8, 7).canReduce).toBe(false);
    expect(organization.canReduceSeats(10, 8, 8).canReduce).toBe(true);
    expect(organization.isValidPhone('+1 (234) 567-8901')).toBe(true);
    expect(organization.isValidPhone('not a phone')).toBe(false);
    expect(organization.isValidOrganizationType('unsupported')).toBe(false);
  });
  it('preserves subscription status and billing validation without inventing lifetime behavior', () => {
    expect(subscription.isValidSubscriptionStatus('grace_period')).toBe(true);
    expect(subscription.isValidSubscriptionStatus('unsupported')).toBe(false);
    expect(subscription.isValidBillingCycle('annual')).toBe(true);
    expect(subscription.isValidBillingCycle('lifetime')).toBe(false);
    expect(subscription.getBillingCycleDisplayName('monthly')).toBe('Monthly');
    expect(subscription.getBillingCycleDisplayName('lifetime')).toBe('lifetime');
    expect(subscription.validateSeatCount(3, 2).valid).toBe(false);
  });
});
