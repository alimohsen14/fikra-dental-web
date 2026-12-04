import { Injectable } from '@nestjs/common';
import type { OutgoingConfirmation, OutgoingText, WhatsAppProvider } from './whatsapp.provider.js';
import { getMetaWhatsappConfig } from '../config/env.js';

/** Real delivery through the WhatsApp Cloud API (Meta). Settings come from the environment (see .env.example). */
@Injectable()
export class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'meta';

  private cfg() {
    const c = getMetaWhatsappConfig();
    if (!c.token || !c.phoneNumberId) throw new Error('إعدادات واتساب ناقصة (META_WA_TOKEN / META_WA_PHONE_NUMBER_ID)');
    return { ...c, token: c.token, phoneNumberId: c.phoneNumberId };
  }

  private async post(payload: Record<string, unknown>): Promise<{ messageId: string }> {
    const c = this.cfg();
    const res = await fetch(`https://graph.facebook.com/${c.version}/${c.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
    if (!res.ok || !json.messages?.[0]?.id) {
      throw new Error(`واتساب رفض الرسالة: ${json.error?.message ?? res.status}${json.error?.code ? ` (${json.error.code})` : ''}`);
    }
    return { messageId: json.messages[0].id };
  }

  async sendText(msg: OutgoingText): Promise<{ messageId: string }> {
    return this.post({ to: msg.to, type: 'text', text: { body: msg.body, preview_url: true } });
  }

  async sendConfirmation(msg: OutgoingConfirmation): Promise<{ messageId: string }> {
    const c = this.cfg();
    if (c.mode === 'template') {
      if (!c.template) throw new Error('META_WA_TEMPLATE_NAME مطلوب بوضع القالب');
      // A template variable cannot contain line breaks, so they become " | ".
      const value = msg.body.replace(/\s*\n+\s*/g, ' | ');
      return this.post({
        to: msg.to,
        type: 'template',
        template: { name: c.template, language: { code: c.lang }, components: [
            { type: 'body', parameters: [{ type: 'text', text: value }] },
            ...(this.cfg().templateButtons
              ? [
                  { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'yes' }] },
                  { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'no' }] },
                ]
              : []),
          ],
        },
      });
    }
    // Text mode: the patient taps a button instead of typing (buttons work inside the 24h window).
    const body = msg.body
      .split('\n')
      .filter((l) => !/^(للتأكيد|للإلغاء)\s/u.test(l.trim()))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return this.post({
      to: msg.to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: `${body}\n\nهل تؤكد حضورك؟` },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'yes', title: 'تأكيد الموعد ✅' } },
            { type: 'reply', reply: { id: 'no', title: 'إلغاء الموعد ❌' } },
          ],
        },
      },
    });
  }
}
