import { Button, Heading, Section, Text } from '@react-email/components';
import * as React from 'react';

import { BaseLayout } from './base-layout';

export interface EmailDetailRow {
  label: string;
  value: string;
}

export type HighlightTone = 'info' | 'warning' | 'danger' | 'success';

interface NotificationEmailProps {
  title: string;
  message: string;
  category?: string;
  greeting?: string;
  details?: EmailDetailRow[];
  highlightText?: string;
  highlightTone?: HighlightTone;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}

const TONE_STYLES: Record<HighlightTone, { bg: string; border: string; color: string }> = {
  info: { bg: '#EFF6FF', border: '#BFDBFE', color: '#1E40AF' },
  warning: { bg: '#FFFBEB', border: '#FDE68A', color: '#92400E' },
  danger: { bg: '#FEF2F2', border: '#FECACA', color: '#991B1B' },
  success: { bg: '#F0FDF4', border: '#BBF7D0', color: '#166534' },
};

export function NotificationEmail({
  title,
  message,
  category,
  greeting,
  details,
  highlightText,
  highlightTone = 'info',
  ctaLabel = 'Open in Brello',
  ctaUrl,
  footerNote = 'Need help? Contact your HR administrator or support@brello.co.in.',
}: NotificationEmailProps) {
  const paragraphs = message
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const tone = TONE_STYLES[highlightTone] ?? TONE_STYLES.info;

  return (
    <BaseLayout previewText={title}>
      {category && <Text style={badgeStyle}>{category}</Text>}
      <Heading style={heading}>{title}</Heading>
      {greeting && <Text style={body}>{greeting}</Text>}

      {paragraphs.map((paragraph, idx) => (
        <Text key={idx} style={body}>
          {paragraph.split('\n').map((line, lineIdx, arr) => (
            <React.Fragment key={lineIdx}>
              {line}
              {lineIdx < arr.length - 1 && <br />}
            </React.Fragment>
          ))}
        </Text>
      ))}

      {details && details.length > 0 && (
        <Section style={detailCard}>
          <table width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: 'collapse' }}>
            <tbody>
              {details.map((row, idx) => (
                <tr key={idx}>
                  <td style={detailLabelCell}>{row.label}</td>
                  <td style={detailValueCell}>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {highlightText && (
        <Section
          style={{
            ...calloutBox,
            backgroundColor: tone.bg,
            borderColor: tone.border,
          }}
        >
          <Text style={{ ...calloutText, color: tone.color }}>{highlightText}</Text>
        </Section>
      )}

      {ctaUrl && (
        <Section style={{ margin: '24px 0 20px' }}>
          <Button href={ctaUrl} style={ctaButton}>
            {ctaLabel}
          </Button>
        </Section>
      )}

      <Text style={hint}>{footerNote}</Text>
    </BaseLayout>
  );
}

const badgeStyle: React.CSSProperties = {
  display: 'inline-block',
  backgroundColor: '#EFF6FF',
  color: '#1D4ED8',
  border: '1px solid #DBEAFE',
  borderRadius: '999px',
  padding: '4px 12px',
  fontSize: '12px',
  fontWeight: '600',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  margin: '0 0 12px',
};

const heading: React.CSSProperties = {
  fontSize: '21px',
  fontWeight: '700',
  color: '#1F2937',
  margin: '0 0 14px',
  lineHeight: '1.35',
};

const body: React.CSSProperties = {
  fontSize: '15px',
  color: '#374151',
  lineHeight: '1.6',
  margin: '0 0 14px',
};

const detailCard: React.CSSProperties = {
  backgroundColor: '#F9FAFB',
  border: '1px solid #E5E7EB',
  borderRadius: '8px',
  padding: '12px 16px',
  margin: '16px 0',
};

const detailLabelCell: React.CSSProperties = {
  fontSize: '13px',
  color: '#6B7280',
  fontWeight: '500',
  padding: '6px 8px 6px 0',
  verticalAlign: 'top',
  width: '40%',
};

const detailValueCell: React.CSSProperties = {
  fontSize: '13px',
  color: '#111827',
  fontWeight: '600',
  padding: '6px 0',
  textAlign: 'right',
  verticalAlign: 'top',
};

const calloutBox: React.CSSProperties = {
  borderRadius: '8px',
  border: '1px solid',
  padding: '12px 16px',
  margin: '16px 0',
};

const calloutText: React.CSSProperties = {
  fontSize: '14px',
  lineHeight: '1.5',
  margin: 0,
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
  fontSize: '12px',
  color: '#9CA3AF',
  margin: '16px 0 0',
};
