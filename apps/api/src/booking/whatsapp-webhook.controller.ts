import { Controller, ForbiddenException, Get, Headers, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/auth.decorators.js';
import { WhatsAppWebhookService } from './whatsapp-webhook.service.js';

/** The address Meta calls. Public, but every call is checked (verify token for setup, signature for events). */
@Public()
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  constructor(private readonly webhook: WhatsAppWebhookService) {}

  @Get()
  verify(@Query('hub.mode') mode: string | undefined, @Query('hub.verify_token') token: string | undefined, @Query('hub.challenge') challenge: string | undefined, @Res() res: Response) {
    const out = this.webhook.verify(mode, token, challenge);
    if (out === null) throw new ForbiddenException();
    res.type('text/plain').send(out);
  }

  @Post()
  @HttpCode(200)
  async receive(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature: string | undefined) {
    if (!this.webhook.validSignature(req.rawBody, signature)) throw new ForbiddenException();
    await this.webhook.process(req.body as never);
    return { ok: true };
  }
}
