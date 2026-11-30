import { Button, Heading, Section, Text } from '@react-email/components';
import * as React from 'react';

import { BaseLayout } from './base-layout';

interface BillingInvoiceEmailProps {
  organizationName: string;
  invoiceNumber: string;
  planName: string;
  billingCycle: string;
  billingPeriod: string;
  employeeCount: number;
  subtotal: string;
  gstAmount: string;
  total: string;
  dueDate: string;
  invoiceStatus: string;
  invoiceUrl?: string;
}

export function BillingInvoiceEmail({
  organizationName,
  invoiceNumber,
  planName,
  billingCycle,
  billingPeriod,
  employeeCount,
  subtotal,
  gstAmount,
  total,
  dueDate,
  invoiceStatus,
  invoiceUrl = 'http://localhost:5173/billing/invoice',
}: BillingInvoiceEmailProps) {
  return (
    <BaseLayout previewText={`Invoice ${invoiceNumber} — ${total} due ${dueDate}`}>
      <Heading style={heading}>Invoice {invoiceNumber}</Heading>
      <Text style={body}>
        An invoice has been generated for <strong>{organizationName}</strong>.
      </Text>

      <Section style={summaryBox}>
        <Text style={summaryRow}>
          <strong>Plan:</strong> {planName} ({billingCycle})
        </Text>
        <Text style={summaryRow}>
          <strong>Billing Period:</strong> {billingPeriod}
        </Text>
        <Text style={summaryRow}>
          <strong>Active Employees:</strong> {employeeCount}
        </Text>
        <Text style={summaryRow}>
          <strong>Subtotal:</strong> {subtotal}
        </Text>
        <Text style={summaryRow}>
          <strong>GST:</strong> {gstAmount}
        </Text>
        <Text style={summaryRow}>
          <strong>Total Due:</strong> {total}
        </Text>
        <Text style={summaryRow}>
          <strong>Due Date:</strong> {dueDate} ({invoiceStatus})
        </Text>
      </Section>

      <Text style={body}>
        Please review and pay this invoice before the due date to keep your
        subscription active.
      </Text>

      <Section style={{ margin: '28px 0' }}>
        <Button href={invoiceUrl} style={ctaButton}>
          View & Pay Invoice
        </Button>
      </Section>

      <Text style={hint}>
        A PDF copy of this invoice is attached when available.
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

const summaryBox: React.CSSProperties = {
  backgroundColor: '#F9FAFB',
  border: '1px solid #E5E7EB',
  borderRadius: '6px',
  padding: '16px',
  margin: '16px 0',
};

const summaryRow: React.CSSProperties = {
  fontSize: '14px',
  color: '#374151',
  margin: '4px 0',
  lineHeight: '1.5',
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
