import { Button, Heading, Section, Text } from '@react-email/components';
import * as React from 'react';

import { BaseLayout } from './base-layout';

interface PlanExpiryReminderProps {
  organizationName: string;
  planName: string;
  daysRemaining: number;
  expiryDate: string;
  billingUrl?: string;
}

export function PlanExpiryReminderEmail({
  organizationName,
  planName,
  daysRemaining,
  expiryDate,
  billingUrl = 'http://localhost:5173/billing/plan',
}: PlanExpiryReminderProps) {
  const timeframe =
    daysRemaining <= 0
      ? 'today'
      : daysRemaining === 1
        ? 'tomorrow'
        : `in ${daysRemaining} days`;

  return (
    <BaseLayout previewText={`Your ${planName} plan expires ${timeframe}`}>
      <Heading style={heading}>Your subscription is expiring soon</Heading>
      <Text style={body}>Hi there,</Text>
      <Text style={body}>
        The <strong>{planName}</strong> subscription for{' '}
        <strong>{organizationName}</strong> is scheduled to expire on{' '}
        <strong>{expiryDate}</strong> ({timeframe}).
      </Text>
      <Text style={body}>
        Please renew your plan or settle any pending invoice before the expiry
        date to avoid service interruption.
      </Text>

      <Section style={{ margin: '32px 0' }}>
        <Button href={billingUrl} style={ctaButton}>
          Renew Subscription
        </Button>
      </Section>

      <Text style={hint}>
        Need help or want to adjust your plan? Visit Billing in your Brello
        workspace or reply to this email.
      </Text>
    </BaseLayout>
  );
}

const heading: React.CSSProperties = {
  fontSize: '22px',
  fontWeight: '700',
  color: '#1F2937',
  margin: '0 0 16px',
};

const body: React.CSSProperties = {
  fontSize: '15px',
  color: '#374151',
  lineHeight: '1.6',
  margin: '0 0 12px',
};

const ctaButton: React.CSSProperties = {
  backgroundColor: '#3B82F6',
  color: '#FFFFFF',
  padding: '12px 24px',
  borderRadius: '6px',
  fontSize: '15px',
  fontWeight: '600',
  textDecoration: 'none',
};

const hint: React.CSSProperties = {
  fontSize: '13px',
  color: '#9CA3AF',
  margin: 0,
};
