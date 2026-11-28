import { Module } from '@nestjs/common';
import { getWhatsappProvider } from '../config/env.js';
import { MessagesController } from './messages.controller.js';
import { MessagesScheduler } from './messages.scheduler.js';
import { MessagesService } from './messages.service.js';
import { MetaWhatsAppProvider } from './meta-whatsapp.provider.js';
import { DummyWhatsAppProvider, WHATSAPP_PROVIDER } from './whatsapp.provider.js';

@Module({
  controllers: [MessagesController],
  providers: [
    DummyWhatsAppProvider,
    MetaWhatsAppProvider,
    {
      provide: WHATSAPP_PROVIDER,
      inject: [DummyWhatsAppProvider, MetaWhatsAppProvider],
      useFactory: (dummy: DummyWhatsAppProvider, meta: MetaWhatsAppProvider) => {
        const name = getWhatsappProvider();
        if (name === 'dummy') return dummy;
        if (name === 'meta') return meta;
        throw new Error(`WHATSAPP_PROVIDER="${name}" is not available (dummy or meta)`);
      },
    },
    MessagesService,
    MessagesScheduler,
  ],
  exports: [MessagesService, DummyWhatsAppProvider, WHATSAPP_PROVIDER],
})
export class MessagingModule {}
