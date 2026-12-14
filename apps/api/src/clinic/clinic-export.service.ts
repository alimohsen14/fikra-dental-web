import { stat } from 'node:fs/promises';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ZipFile } from 'yazl';
import { ChequeStorage } from '../cheques/cheques.storage.js';
import { PrismaService } from '../database/prisma.service.js';
import { localDate } from '../scheduling/clinic-time.js';
import { TenantPrismaService } from '../tenant/tenant-prisma.service.js';
import { XrayStorage } from '../xrays/xrays.storage.js';
import { LOGO_URL_PREFIX } from './logo.js';
import { LogoStorage } from './logo.storage.js';
import { buildXlsx, type Cell, type Sheet } from './xlsx.js';

// Arabic labels, the same words the web app shows.
const APPOINTMENT_STATUS: Record<string, string> = { PENDING: 'بانتظار التأكيد', CONFIRMED: 'مؤكد', COMPLETED: 'مكتمل', CANCELLED: 'ملغي' };
const TREATMENT_STATUS: Record<string, string> = { OPEN: 'مفتوح', CLOSED: 'مغلق', CANCELLED: 'ملغي' };
const SESSION_STATUS: Record<string, string> = { PLANNED: 'لم تتم', COMPLETED: 'تمت' };
const METHOD: Record<string, string> = { CASH: 'نقداً', CARD: 'بطاقة', TRANSFER: 'تحويل', OTHER: 'أخرى', CHEQUE: 'شك' };
const ROW_STATUS: Record<string, string> = { ACTIVE: 'فعّال', VOIDED: 'ملغى' };
const CHEQUE_STATUS: Record<string, string> = { PENDING: 'لم يُصرف بعد', CASHED: 'مصروف', RETURNED: 'مرتجع', ENDORSED: 'محوّل لصادر', CANCELLED: 'ملغي' };
const CHEQUE_DIRECTION: Record<string, string> = { INCOMING: 'وارد', OUTGOING: 'صادر' };
const REFUND: Record<string, string> = { CASH: 'رجعت نقداً', CHEQUE: 'رجعت بشك من المورد', CREDIT: 'رصيد لنا عند المورد' };
const GENDER: Record<string, string> = { MALE: 'ذكر', FEMALE: 'أنثى' };
const ROLE: Record<string, string> = { OWNER: 'مالك', DOCTOR: 'طبيب', SECRETARY: 'سكرتير' };
const SALARY_KIND: Record<string, string> = { SALARY: 'راتب', ADVANCE: 'سلفة' };
const yesNo = (b: boolean) => (b ? 'نعم' : 'لا');

/** Agorot -> shekels for reading (2 decimals). The database keeps integers; this is only the spreadsheet's view. */
const money = (agorot: number | null | undefined): Cell => (agorot === null || agorot === undefined ? null : agorot / 100);

/** A name that is safe as a folder or file name inside the zip. */
// oxlint-disable-next-line no-control-regex
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '-';

export interface ClinicExport {
  fileName: string;
  zip: ZipFile;
}

/**
 * The owner's copy of their own clinic's data: one zip with an Excel file (a tab per kind of record) and the
 * uploaded pictures (X-rays by patient, cheque photos, the logo). Everything is read through `tenant.db`, so only
 * this clinic's rows can end up in it; the `Clinic` row itself comes from the raw client like the other settings.
 */
@Injectable()
export class ClinicExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantPrismaService,
    private readonly xrayFiles: XrayStorage,
    private readonly chequeFiles: ChequeStorage,
    private readonly logos: LogoStorage,
  ) {}

  /**
   * Must run with the clinic set as the tenant (the owner's request does that; the server command uses tenantStorage.run).
   * `actorId` is the owner who pressed the button, or null when run on the server with `pnpm --filter api export:clinic`.
   */
  async build(clinicId: string, actorId: string | null): Promise<ClinicExport> {
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId }, select: { name: true, timezone: true, currency: true, logoUrl: true } });
    if (!clinic) throw new NotFoundException('العيادة غير موجودة');
    const tz = clinic.timezone;
    const db = this.tenant.db;

    const [patients, doctors, staff, appointments, types, treatments, sessions, payments, cheques, expenses, expensePayments, returns, salaryEntries, salaryPayments, xrays] =
      await Promise.all([
        db.patient.findMany({ orderBy: { createdAt: 'asc' } }),
        db.doctor.findMany({ orderBy: { createdAt: 'asc' } }),
        // Only what the owner sees on the staff page: never password hashes or two-factor secrets.
        db.user.findMany({ select: { id: true, fullName: true, username: true, phone: true, role: true, canManagePayments: true, isActive: true, monthlySalary: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
        db.appointment.findMany({ orderBy: { startsAt: 'asc' } }),
        db.treatmentType.findMany(),
        db.treatment.findMany({ include: { teeth: true }, orderBy: { startedAt: 'asc' } }),
        db.session.findMany({ orderBy: [{ treatmentId: 'asc' }, { number: 'asc' }] }),
        db.payment.findMany({ orderBy: { paidAt: 'asc' } }),
        db.cheque.findMany({ orderBy: { createdAt: 'asc' } }),
        db.expense.findMany({ include: { category: { select: { name: true } }, supplier: { select: { name: true } } }, orderBy: { incurredAt: 'asc' } }),
        db.expensePayment.findMany({ orderBy: { paidAt: 'asc' } }),
        db.expenseReturn.findMany({ orderBy: { returnedAt: 'asc' } }),
        db.salaryEntry.findMany({ orderBy: [{ month: 'asc' }] }),
        db.salaryPayment.findMany({ orderBy: { paidAt: 'asc' } }),
        db.xRay.findMany({ orderBy: { createdAt: 'asc' } }),
      ]);

    // ---- lookups: ids -> readable names
    const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
    const patientById = byId(patients);
    const doctorById = byId(doctors);
    const userById = byId(staff);
    const typeById = byId(types);
    const treatmentById = byId(treatments);
    const expenseById = byId(expenses);
    const entryById = byId(salaryEntries);
    const patientName = (id: string | null | undefined) => (id ? (patientById.get(id)?.fullName ?? '') : '');
    const doctorName = (id: string | null | undefined) => (id ? (doctorById.get(id)?.fullName ?? '') : '');
    const userName = (id: string | null | undefined) => (id ? (userById.get(id)?.fullName ?? '') : '');
    const typeName = (id: string) => {
      const t = typeById.get(id);
      if (!t) return '';
      const parent = t.parentId ? typeById.get(t.parentId)?.name : undefined;
      return parent ? `${parent} - ${t.name}` : t.name;
    };
    const treatmentLabel = (id: string | null | undefined) => {
      const t = id ? treatmentById.get(id) : undefined;
      if (!t) return '';
      const kinds = [...new Set(t.teeth.map((x) => typeName(x.treatmentTypeId)))].join('، ');
      return kinds || (t.description ?? '');
    };

    // ---- time: exact moments in the clinic's clock with AM/PM, calendar days as YYYY-MM-DD
    const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true });
    const at = (d: Date | null | undefined): Cell => {
      if (!d) return null;
      const [hm, ampm] = timeFmt.format(d).split(' ');
      return `${localDate(d, tz)} ${hm} ${ampm === 'PM' ? 'م' : 'ص'}`;
    };
    const day = (d: Date | null | undefined): Cell => (d ? localDate(d, tz) : null);
    const dateOnly = (d: Date | null | undefined): Cell => (d ? d.toISOString().slice(0, 10) : null); // @db.Date columns

    // ---- files: X-rays in a folder per patient, cheque photos, the logo. A file missing on disk is noted, not fatal.
    const zip = new ZipFile();
    const missing = 'الملف غير موجود على السيرفر';
    const addFile = async (path: string | null, zipPath: string): Promise<string> => {
      if (!path) return missing;
      const s = await stat(path).catch(() => null);
      if (!s?.isFile()) return missing;
      zip.addFile(path, zipPath, { compress: false }); // pictures are already compressed
      return zipPath;
    };

    const xrayPaths: string[] = [];
    for (const x of xrays) {
      const p = patientById.get(x.patientId);
      const folder = `xrays/${safeName(p?.fullName ?? '-')} (${x.patientId.slice(0, 8)})`;
      const ext = x.file.slice(x.file.lastIndexOf('.'));
      xrayPaths.push(await addFile(this.xrayFiles.pathOf(x.file), `${folder}/${localDate(x.createdAt, tz)}_${x.id.slice(0, 8)}${ext}`));
    }
    const chequePaths: string[] = [];
    for (const c of cheques) {
      if (!c.image) {
        chequePaths.push('');
        continue;
      }
      const ext = c.image.slice(c.image.lastIndexOf('.'));
      const name = c.chequeNumber ? `${safeName(c.chequeNumber)}_${c.id.slice(0, 8)}` : c.id.slice(0, 8);
      chequePaths.push(await addFile(this.chequeFiles.pathOf(c.image), `cheques/${name}${ext}`));
    }
    if (clinic.logoUrl?.startsWith(LOGO_URL_PREFIX)) {
      const file = clinic.logoUrl.slice(LOGO_URL_PREFIX.length);
      await addFile(this.logos.pathOf(file), `logo${file.slice(file.lastIndexOf('.'))}`);
    }

    const paidByTreatment = new Map<string, number>();
    for (const p of payments) if (p.status === 'ACTIVE') paidByTreatment.set(p.treatmentId, (paidByTreatment.get(p.treatmentId) ?? 0) + p.amount);

    const cur = clinic.currency;
    const sheets: Sheet[] = [
      {
        name: 'المرضى',
        header: ['الاسم', 'الهاتف', 'رقم الهوية', 'تاريخ الميلاد', 'الجنس', 'المنطقة', 'العنوان', 'تنبيهات طبية', 'ملاحظات', 'مؤرشف', 'تاريخ التسجيل'],
        rows: patients.map((p) => [p.fullName, p.phone, p.nationalId, dateOnly(p.birthDate), p.gender ? GENDER[p.gender] : null, p.region, p.address, p.medicalAlerts, p.notes, yesNo(!!p.archivedAt), at(p.createdAt)]),
      },
      {
        name: 'المواعيد',
        header: ['المريض', 'الهاتف', 'الطبيب', 'البداية', 'النهاية', 'الحالة', 'ملاحظات', 'سبب الإلغاء', 'حجز من المريض'],
        rows: appointments.map((a) => [patientName(a.patientId), patientById.get(a.patientId)?.phone, doctorName(a.doctorId), at(a.startsAt), at(a.endsAt), APPOINTMENT_STATUS[a.status], a.notes, a.cancelReason, yesNo(a.bookedByPatient)]),
      },
      {
        name: 'العلاجات',
        header: ['المريض', 'الطبيب', 'نوع العلاج', 'الأسنان', 'الوصف', `التكلفة (${cur})`, 'المدفوع', 'المتبقي', 'عدد الجلسات', 'الحالة', 'تاريخ البدء', 'تاريخ الإغلاق'],
        rows: treatments.map((t) => {
          const paid = paidByTreatment.get(t.id) ?? 0;
          const teeth = t.teeth.map((x) => x.toothCode).sort((a, b) => a - b).join('، ');
          return [patientName(t.patientId), doctorName(t.doctorId), treatmentLabel(t.id), teeth, t.description, money(t.totalCost), money(paid), money(t.totalCost - paid), t.plannedSessions, TREATMENT_STATUS[t.status], at(t.startedAt), at(t.closedAt)];
        }),
      },
      {
        name: 'الجلسات',
        header: ['المريض', 'العلاج', 'رقم الجلسة', 'الحالة', 'تاريخ الإنجاز', 'ملاحظات'],
        rows: sessions.map((s) => {
          const t = treatmentById.get(s.treatmentId);
          return [patientName(t?.patientId), treatmentLabel(s.treatmentId), s.number, SESSION_STATUS[s.status], at(s.completedAt), s.notes];
        }),
      },
      {
        name: 'دفعات المرضى',
        header: ['المريض', 'العلاج', `المبلغ (${cur})`, 'الطريقة', 'التاريخ', 'ملاحظة', 'الحالة', 'سبب الإلغاء', 'سجّلها'],
        rows: payments.map((p) => [patientName(p.patientId), treatmentLabel(p.treatmentId), money(p.amount), METHOD[p.method], day(p.paidAt), p.note, ROW_STATUS[p.status], p.voidReason, userName(p.createdByUserId)]),
      },
      {
        name: 'الشيكات',
        header: ['النوع', 'الحالة', `المبلغ (${cur})`, 'تاريخ الاستحقاق', 'رقم الشك', 'البنك', 'رقم الحساب', 'صاحب الشك', 'هاتفه', 'المريض', 'ملاحظات', 'تاريخ الصرف', 'تاريخ الإرجاع', 'سبب الإرجاع', 'سبب الإلغاء', 'الصورة'],
        rows: cheques.map((c, i) => [CHEQUE_DIRECTION[c.direction], CHEQUE_STATUS[c.status], money(c.amount), dateOnly(c.dueDate), c.chequeNumber, c.bankName, c.accountNumber, c.drawerName, c.drawerPhone, patientName(c.patientId), c.notes, day(c.cashedAt), day(c.returnedAt), c.returnReason, c.cancelReason, chequePaths[i]]),
      },
      {
        name: 'المصاريف',
        header: ['التاريخ', 'التصنيف', 'المورد', 'الوصف', `المبلغ (${cur})`, 'الحالة', 'سبب الإلغاء'],
        rows: expenses.map((e) => [day(e.incurredAt), e.category.name, e.supplier?.name, e.description, money(e.amount), ROW_STATUS[e.status], e.voidReason]),
      },
      {
        name: 'دفعات المصاريف',
        header: ['المصروف', 'المورد', `المبلغ (${cur})`, 'باقي نقدي رجع', 'الطريقة', 'التاريخ', 'ملاحظة', 'الحالة', 'سبب الإلغاء'],
        rows: expensePayments.map((p) => {
          const e = expenseById.get(p.expenseId);
          return [e?.description ?? e?.category.name, e?.supplier?.name, money(p.amount), money(p.changeCash), METHOD[p.method], day(p.paidAt), p.note, ROW_STATUS[p.status], p.voidReason];
        }),
      },
      {
        name: 'المرتجعات',
        header: ['المصروف', 'المورد', `القيمة (${cur})`, 'المبلغ الراجع', 'كيف رجع', 'التاريخ', 'السبب', 'الحالة', 'سبب الإلغاء'],
        rows: returns.map((r) => {
          const e = expenseById.get(r.expenseId);
          return [e?.description ?? e?.category.name, e?.supplier?.name, money(r.amount), money(r.refundAmount), r.refundMethod ? REFUND[r.refundMethod] : null, day(r.returnedAt), r.reason, ROW_STATUS[r.status], r.voidReason];
        }),
      },
      {
        name: 'الرواتب',
        header: ['الموظف', 'الشهر', `الراتب (${cur})`, 'مكافأة أو خصم', 'ملاحظة'],
        rows: salaryEntries.map((s) => [userName(s.userId), s.month, money(s.baseAmount), money(s.adjustment), s.adjustNote]),
      },
      {
        name: 'دفعات الرواتب',
        header: ['الموظف', 'الشهر', 'النوع', `المبلغ (${cur})`, 'الطريقة', 'التاريخ', 'ملاحظة', 'الحالة', 'سبب الإلغاء'],
        rows: salaryPayments.map((p) => {
          const e = entryById.get(p.entryId);
          return [userName(e?.userId), e?.month, SALARY_KIND[p.kind], money(p.amount), METHOD[p.method], day(p.paidAt), p.note, ROW_STATUS[p.status], p.voidReason];
        }),
      },
      {
        name: 'الأشعة',
        header: ['المريض', 'العلاج', 'التاريخ', 'ملاحظة', 'الملف'],
        rows: xrays.map((x, i) => [patientName(x.patientId), treatmentLabel(x.treatmentId), at(x.createdAt), x.note, xrayPaths[i]]),
      },
      {
        name: 'الأطباء',
        header: ['الاسم', 'التخصص', 'الهاتف', 'مدة الموعد (دقيقة)', 'فعّال'],
        rows: doctors.map((d) => [d.fullName, d.specialty, d.phone, d.appointmentMinutes, yesNo(d.isActive)]),
      },
      {
        name: 'الموظفون',
        header: ['الاسم', 'اسم المستخدم', 'الهاتف', 'الدور', 'صلاحية الدفعات', 'فعّال', `الراتب الشهري (${cur})`],
        rows: staff.map((u) => [u.fullName, u.username, u.phone, ROLE[u.role] ?? u.role, yesNo(u.canManagePayments || u.role === 'OWNER'), yesNo(u.isActive), money(u.monthlySalary)]),
      },
    ];

    const today = localDate(new Date(), tz);
    zip.addBuffer(await buildXlsx(sheets), `بيانات العيادة ${today}.xlsx`);
    zip.end();

    await db.auditLog.create({
      data: {
        clinicId,
        actorUserId: actorId,
        action: 'CLINIC_DATA_EXPORTED',
        entityType: 'Clinic',
        entityId: clinicId,
        after: { via: actorId ? 'owner' : 'server-command', patients: patients.length, appointments: appointments.length, xrays: xrays.length, cheques: cheques.length },
      },
    });

    return { fileName: `fikra-${today}.zip`, zip };
  }
}
