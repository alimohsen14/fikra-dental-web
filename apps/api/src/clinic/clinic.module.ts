import { Module } from '@nestjs/common';
import { ChequeStorage } from '../cheques/cheques.storage.js';
import { XrayStorage } from '../xrays/xrays.storage.js';
import { ClinicExportService } from './clinic-export.service.js';
import { ClinicController } from './clinic.controller.js';
import { ClinicService } from './clinic.service.js';
import { LogoStorage } from './logo.storage.js';

@Module({
  controllers: [ClinicController],
  providers: [ClinicService, ClinicExportService, LogoStorage, XrayStorage, ChequeStorage],
  exports: [ClinicService],
})
export class ClinicModule {}
