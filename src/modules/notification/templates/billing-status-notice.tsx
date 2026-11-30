import { Button, Heading, Section, Text } from '@react-email/components';
import * as React from 'react';

import { BaseLayout } from './base-layout';

interface BillingStatusNoticeProps {
  previewText: string;
  headingText: string;
  organizationName: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
}

export function BillingStatusNoticeEmail({
  previewText,
  headingText,
  organizationName,
  bodyText,
  ctaLabel = 'Manage Billing',
  ctaUrl = 'http://localhost:5173/billing/plan',
}: BillingStatusNoticeProps) {
  return (
    <BaseLayout previewText={previewText}>
      <Heading style={heading}>{headingText}</Heading>
      <Text style={body}>
        Organization: <strong>{organizationName}</strong>
      </Text>
      <Text style={body}>{bodyText}</Text>

      {ctaUrl && (
        <Section style={{ margin: '28px 0' }}>
          <Button href={ctaUrl} style={ctaButton}>
            {ctaLabel}
          </Button>
        </Section>
      )}

      <Text style={hint}>
        Questions? Contact Brello support at contact@brello.co.in.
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
