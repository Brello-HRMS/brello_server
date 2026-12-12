import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { render } from '@react-email/render';
import * as nodemailer from 'nodemailer';
import * as React from 'react';
import { Resend } from 'resend';

import { SendNotificationDto } from '../dto/send-notification.dto';
import { OtpEmail } from '../templates/otp-email';
import { TrialReminderEmail } from '../templates/trial-reminder';
import { PlanExpiryReminderEmail } from '../templates/plan-expiry-reminder';
import { BillingInvoiceEmail } from '../templates/billing-invoice';
import { BillingStatusNoticeEmail } from '../templates/billing-status-notice';
import {
  NotificationEmail,
  type EmailDetailRow,
  type HighlightTone,
} from '../templates/notification-email';
import { GmailSenderService } from '../../email-integration/services/gmail-sender.service';

@Injectable()
export class EmailNotificationService {
  private readonly logger = new Logger(EmailNotificationService.name);
  private readonly provider: 'resend' | 'smtp' | 'none';
  private readonly fromAddress: string;
  private readonly resend: Resend | null = null;
  private readonly smtp: nodemailer.Transporter | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly gmailSender: GmailSenderService,
  ) {
    const configured = this.configService.get<string>(
      'email.provider',
      'resend',
    );

    if (configured === 'smtp') {
      const host = this.configService.get<string>('smtp.host');
      const user = this.configService.get<string>('smtp.user');
      if (host && user) {
        this.smtp = nodemailer.createTransport({
          host,
          port: this.configService.get<number>('smtp.port', 587),
          secure: this.configService.get<boolean>('smtp.secure', false),
          auth: {
            user,
            pass: this.configService.get<string>('smtp.password'),
          },
        });
        this.fromAddress =
          this.configService.get<string>('smtp.from') || `Brello <${user}>`;
        this.provider = 'smtp';
        this.logger.log('Email provider: SMTP');
      } else {
        this.logger.warn(
          'email.provider=smtp but smtp.host/smtp.user not set — email disabled',
        );
        this.provider = 'none';
        this.fromAddress = '';
      }
    } else {
      const apiKey = this.configService.get<string>('resend.api_key');
      this.fromAddress =
        this.configService.get<string>('resend.from') ||
        'Brello <noreply@brello.co.in>';
      if (apiKey) {
        this.resend = new Resend(apiKey);
        this.provider = 'resend';
        this.logger.log('Email provider: Resend');
      } else {
        this.logger.warn(
          'email.provider=resend but resend.api_key not set — email disabled',
        );
        this.provider = 'none';
      }
    }
  }

  async send(dto: SendNotificationDto): Promise<void> {
    const to = dto.target_email;
    if (!to) {
      this.logger.error('Cannot send email: missing target_email');
      return;
    }

    const html = await this.renderTemplate(dto);

    let mailAttachments: {
      filename: string;
      content?: Buffer | string;
      path?: string;
    }[] = [];
    if (dto.attachments && dto.attachments.length > 0) {
      type ResolvedAttachment = {
        filename: string;
        content?: Buffer | string;
        path?: string;
      };
      const resolved = await Promise.all(
        dto.attachments.map(async (att): Promise<ResolvedAttachment | null> => {
          if (att.content) {
            const content =
              att.encoding === 'base64'
                ? Buffer.from(att.content, 'base64')
                : att.content;
            return { filename: att.filename, content };
          } else if (att.url) {
            // Download the file from the URL to a Buffer (resolve local /api/v1/... paths directly)
            try {
              const targetUrl = att.url.startsWith('/')
                ? `http://127.0.0.1:${this.configService.get<number>('http.port', 8000)}${att.url}`
                : att.url;
              const response = await fetch(targetUrl);
              if (!response.ok) {
                this.logger.error(
                  `Failed to download attachment ${att.filename} from ${att.url}: ${response.statusText}`,
                );
                return null;
              }
              const arrayBuffer = await response.arrayBuffer();
              return {
                filename: att.filename,
                content: Buffer.from(arrayBuffer),
              };
            } catch (err) {
              this.logger.error(
                `Error downloading attachment ${att.filename}: ${(err as Error).message}`,
              );
              return null;
            }
          }
          return null;
        }),
      );
      mailAttachments = resolved.filter(
        (item): item is ResolvedAttachment => item !== null,
      );
    }

    // Per-organization Gmail integration takes precedence: if the org has an
    // active connected account, send from it. Falls through to the default
    // provider when there's no active integration.
    if (dto.organization_id) {
      try {
        const sentViaGmail = await this.gmailSender.sendForOrganization(
          dto.organization_id,
          { to, subject: dto.title, html, attachments: mailAttachments },
        );
        if (sentViaGmail) {
          this.logger.log(`Email sent to ${to} via org Gmail: "${dto.title}"`);
          return;
        }
      } catch (error) {
        // A Gmail failure should not silently drop the mail — log and fall back
        // to the default provider (if any) so delivery still has a chance.
        this.logger.error(
          `Org Gmail send failed for ${to}, falling back to default provider: ${
            (error as Error).message
          }`,
        );
      }
    }

    if (this.provider === 'none') {
      this.logger.warn(
        'No email provider configured — skipping email delivery',
      );
      return;
    }

    try {
      if (this.provider === 'smtp') {
        await this.smtp!.sendMail({
          from: this.fromAddress,
          to,
          subject: dto.title,
          html,
          attachments: mailAttachments,
        });
      } else {
        const { error } = await this.resend!.emails.send({
          from: this.fromAddress,
          to,
          subject: dto.title,
          html,
          attachments: mailAttachments.length > 0 ? mailAttachments : undefined,
        });
        if (error) throw new Error(error.message);
      }
      this.logger.log(
        `Email sent to ${to} via ${this.provider}: "${dto.title}"`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send email to ${to}: ${error.message}`,
        error.stack,
      );
      throw error; // re-throw so BullMQ worker triggers retry
    }
  }

  private async renderTemplate(dto: SendNotificationDto): Promise<string> {
    const templateType = dto.metadata?.template as string | undefined;

    if (templateType === 'otp') {
      const element = React.createElement(OtpEmail, {
        otp: dto.metadata?.otp as string,
        purpose: dto.metadata?.purpose ?? 'login',
        expiresInMinutes: (dto.metadata?.expiresInMinutes as number) ?? 10,
      });
      return render(element);
    }

    if (templateType === 'trial-reminder') {
      const element = React.createElement(TrialReminderEmail, {
        organizationName:
          (dto.metadata?.organizationName as string) ?? 'Your organization',
        daysRemaining: (dto.metadata?.daysRemaining as number) ?? 3,
        trialEndDate: (dto.metadata?.trialEndDate as string) ?? '',
        upgradeUrl: dto.metadata?.upgradeUrl as string | undefined,
      });
      return render(element);
    }

    if (templateType === 'plan-expiry-reminder') {
      const element = React.createElement(PlanExpiryReminderEmail, {
        organizationName:
          (dto.metadata?.organizationName as string) ?? 'Your organization',
        planName: (dto.metadata?.planName as string) ?? 'Current',
        daysRemaining: (dto.metadata?.daysRemaining as number) ?? 3,
        expiryDate: (dto.metadata?.expiryDate as string) ?? '',
        billingUrl: dto.metadata?.billingUrl as string | undefined,
      });
      return render(element);
    }

    if (templateType === 'billing-invoice') {
      const element = React.createElement(BillingInvoiceEmail, {
        organizationName:
          (dto.metadata?.organizationName as string) ?? 'Your organization',
        invoiceNumber: (dto.metadata?.invoiceNumber as string) ?? '',
        planName: (dto.metadata?.planName as string) ?? '',
        billingCycle: (dto.metadata?.billingCycle as string) ?? '',
        billingPeriod: (dto.metadata?.billingPeriod as string) ?? '',
        employeeCount: (dto.metadata?.employeeCount as number) ?? 0,
        subtotal: (dto.metadata?.subtotal as string) ?? '₹0.00',
        gstAmount: (dto.metadata?.gstAmount as string) ?? '₹0.00',
        total: (dto.metadata?.total as string) ?? '₹0.00',
        dueDate: (dto.metadata?.dueDate as string) ?? '',
        invoiceStatus: (dto.metadata?.invoiceStatus as string) ?? 'Pending',
        invoiceUrl: dto.metadata?.invoiceUrl as string | undefined,
      });
      return render(element);
    }

    if (templateType === 'billing-status-notice') {
      const element = React.createElement(BillingStatusNoticeEmail, {
        previewText: (dto.metadata?.previewText as string) ?? dto.title,
        headingText: (dto.metadata?.headingText as string) ?? dto.title,
        organizationName:
          (dto.metadata?.organizationName as string) ?? 'Your organization',
        bodyText: (dto.metadata?.bodyText as string) ?? dto.message,
        ctaLabel: dto.metadata?.ctaLabel as string | undefined,
        ctaUrl: dto.metadata?.ctaUrl as string | undefined,
      });
      return render(element);
    }

    // Branded general HTML email template for all non-specialized events
    const element = React.createElement(NotificationEmail, {
      title: dto.title,
      message: dto.message,
      category: dto.metadata?.category as string | undefined,
      greeting: dto.metadata?.greeting as string | undefined,
      details: Array.isArray(dto.metadata?.details)
        ? (dto.metadata.details as EmailDetailRow[])
        : undefined,
      highlightText: dto.metadata?.highlightText as string | undefined,
      highlightTone: dto.metadata?.highlightTone as HighlightTone | undefined,
      ctaLabel: dto.metadata?.ctaLabel as string | undefined,
      ctaUrl: dto.metadata?.ctaUrl as string | undefined,
      footerNote: dto.metadata?.footerNote as string | undefined,
    });
    return render(element);
  }
}
