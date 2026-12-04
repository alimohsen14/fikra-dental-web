import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { normalizePhone } from '../common/phone.js';
import { PrismaService } from '../database/prisma.service.js';
import { parseAnswer } from '../messaging/message-text.js';
import { MessagesService } from '../messaging/messages.service.js';
import { BookingService } from './booking.service.js';
import { getMetaDefaultClinicId, getMetaWebhookConfig } from '../config/env.js';

interface WaMessage {
  from?: string;
  type?: string;
  text?: { body?: string };
  interactive?: { button_reply?: { id?: string } }; // a tap on a reply button
  button?: { payload?: string; text?: string }; // a tap on a template quick-reply button
}
interface WaChange {
  value?: {
    messages?: WaMessage[];
    statuses?: { id?: string; status?: string; errors?: { title?: string; message?: string }[] }[];
  };
}
interface WaPayload {
  entry?: { changes?: WaChange[] }[];
}

/** What Meta sends us: patient messages and delivery receipts. */
@Injectable()
export class WhatsAppWebhookService {
  private readonly log = new Logger(WhatsAppWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly booking: BookingService,
  ) {}

  /** Meta's one-time check when the webhook is registered. Returns the challenge only if the token matches. */
  verify(mode: string | undefined, token: string | undefined, challenge: string | undefined): string | null {
    const expected = getMetaWebhookConfig().verifyToken;
    if (!expected || mode !== 'subscribe' || token !== expected) return null;
    return challenge ?? '';
  }

  /** Every real request from Meta carries an HMAC of the body made with the app secret. Anything else is rejected. */
  validSignature(raw: Buffer | undefined, header: string | undefined): boolean {
    const secret = getMetaWebhookConfig().appSecret;
    if (!secret || !raw || !header?.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', secret).update(raw).digest();
    const got = Buffer.from(header.slice(7), 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  }

  async process(payload: WaPayload): Promise<void> {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const m of change.value?.messages ?? []) {
          try {
            await this.onMessage(m);
          } catch (e) {
            this.log.error(`incoming message failed: ${String(e)}`);
          }
        }
        for (const s of change.value?.statuses ?? []) {
          try {
            await this.onStatus(s);
          } catch (e) {
            this.log.error(`status update failed: ${String(e)}`);
          }
        }
      }
    }
  }

  private async onMessage(m: WaMessage): Promise<void> {
    const phone = m.from ? normalizePhone(m.from) : null;
    if (!phone) return;
    const tapped = m.interactive?.button_reply?.id ?? m.button?.payload;
    const answer: 'YES' | 'NO' | null = tapped === 'yes' ? 'YES' : tapped === 'no' ? 'NO' : m.type === 'text' && m.text?.body ? parseAnswer(m.text.body) : null;

    // A yes/no to a confirmation we sent: find the newest unanswered one for this phone, for a visit that is still ahead and still on.
    // An old message about a visit that passed or was cancelled must not swallow the answer (families share one phone).
    if (answer) {
      const pending = await this.prisma.messageLog.findFirst({
        where: {
          toPhone: phone,
          kind: 'CONFIRMATION',
          status: { in: ['SENT', 'DELIVERED'] },
          response: null,
          appointment: { status: { in: ['PENDING', 'CONFIRMED'] }, startsAt: { gt: new Date() } },
        },
        orderBy: { sentAt: 'desc' },
        select: { clinicId: true, appointmentId: true },
      });
      if (pending) {
        await this.messages.handleReply(pending.clinicId, pending.appointmentId, answer);
        return;
      }
    }

    // Anything else: send the booking link. With one shared number the clinic is the one that last wrote to / has this patient.
    const clinicId = await this.clinicFor(phone);
    if (clinicId) await this.booking.handleIncoming(clinicId, phone);
  }

  private async clinicFor(phone: string): Promise<string | null> {
    const last = await this.prisma.messageLog.findFirst({ where: { toPhone: phone }, orderBy: { createdAt: 'desc' }, select: { clinicId: true } });
    if (last) return last.clinicId;
    const patients = await this.prisma.patient.findMany({ where: { phone }, select: { clinicId: true }, take: 5 });
    const clinics = [...new Set(patients.map((p) => p.clinicId))];
    if (clinics.length === 1) return clinics[0]!;
    return getMetaDefaultClinicId();
  }

  private async onStatus(s: { id?: string; status?: string; errors?: { title?: string; message?: string }[] }): Promise<void> {
    if (!s.id) return;
    if (s.status === 'delivered' || s.status === 'read') {
      await this.prisma.messageLog.updateMany({ where: { waMessageId: s.id, status: 'SENT' }, data: { status: 'DELIVERED' } });
    } else if (s.status === 'failed') {
      const why = s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? 'فشل التسليم';
      await this.prisma.messageLog.updateMany({ where: { waMessageId: s.id }, data: { status: 'FAILED', errorMessage: why } });
    }
  }
}
