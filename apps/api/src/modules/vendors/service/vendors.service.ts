/**
 * Vendors business logic. Onboarding, verification, payouts.
 *
 * A vendor is who a stall belongs to and is paid out to, not someone who works in the system: the
 * desk (operators, admins) runs every stall, its orders, prices and requests. So there is no vendor
 * cabinet here, only the desk's view of vendors and the «Стать продавцом» application.
 */
import { PERMISSION } from '@bazar/constants';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { ConflictError, NotFoundError } from '../../../common/errors/domain.errors.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { assertMayManageAccount } from '../../users/domain/account-rank.js';
import type { VendorsRepository, VendorWithCounts } from '../repository/vendors.repository.js';
import type {
  CreateVendorInput,
  PayoutSummary,
  VendorListFilters,
  VendorStatus,
} from '../types/index.js';

export interface VendorsServiceDeps extends ServiceDeps {
  repository: VendorsRepository;
}

export class VendorsService extends BaseService {
  private readonly repository: VendorsRepository;

  constructor(deps: VendorsServiceDeps) {
    super(deps);
    this.repository = deps.repository;
  }

  /**
   * «Стать продавцом»: the caller's own application, whatever the desk decided. It reads by user:
   * the applicant is a customer, and stays one. Null = never applied.
   */
  async myApplication(): Promise<{
    id: string;
    status: VendorStatus;
    displayName: string;
    createdAt: Date;
  } | null> {
    const vendor = await this.repository.findByUserId(this.currentUser().id);
    if (vendor === null) return null;
    return {
      id: vendor.id,
      status: vendor.status as VendorStatus,
      displayName: vendor.displayName,
      createdAt: vendor.createdAt,
    };
  }

  /** The desk reads any vendor of its tenant (vendor:read is theirs). */
  async get(id: string): Promise<VendorWithCounts> {
    this.authorize(PERMISSION.VENDOR_READ);
    return this.getRaw(id);
  }

  async list(filters: VendorListFilters): Promise<PaginatedResult<VendorWithCounts>> {
    this.authorize(PERMISSION.VENDOR_READ);
    return this.repository.list(filters);
  }

  /**
   * A vendor signs up but cannot trade until a human has looked at them:
   * new records start PENDING and their stores stay invisible until then.
   */
  async register(input: CreateVendorInput): Promise<VendorWithCounts> {
    // Anyone signed in may apply, but for themselves: a vendor record (legal name, phone, bank
    // account) bound to another user is the desk's to create, whatever the body says.
    const user = this.currentUser();
    const userId =
      user.permissions.includes(PERMISSION.VENDOR_WRITE) && input.userId !== undefined
        ? input.userId
        : user.id;

    const existing = await this.repository.findByUserId(userId);
    if (existing !== null) throw new ConflictError('This user is already a vendor');

    // Registered businesses must supply a tax id; bazaar sellers trading as
    // individuals legitimately have none.
    if (input.legalType !== 'UNREGISTERED' && input.taxId === undefined) {
      throw new ConflictError('A tax id (STIR) is required for registered businesses');
    }

    return this.repository.create({ ...input, userId });
  }

  async update(id: string, data: Record<string, unknown>): Promise<VendorWithCounts> {
    // The legal name, phone and bank account are the desk's to change: vendor:write is theirs.
    this.authorize(PERMISSION.VENDOR_WRITE);
    await this.getRaw(id);

    return this.repository.update(id, {
      ...(data.displayName !== undefined ? { displayName: data.displayName as string } : {}),
      ...(data.legalName !== undefined ? { legalName: data.legalName as string } : {}),
      ...(data.phone !== undefined ? { phone: data.phone as string } : {}),
      ...(data.email !== undefined ? { email: data.email as string } : {}),
      ...(data.bankAccount !== undefined ? { bankAccount: data.bankAccount as string } : {}),
    });
  }

  async setStatus(id: string, status: VendorStatus): Promise<void> {
    this.authorize(PERMISSION.VENDOR_WRITE);
    const vendor = await this.getRaw(id);
    const roles = await this.repository.rolesOfUser(vendor.userId);
    assertMayManageAccount(this.context(), vendor.userId, roles);

    await this.repository.setStatus(id, status, {
      userId: vendor.userId,
      grantedBy: this.context().user?.id ?? null,
    });
  }

  /** Commission override for a negotiated deal with one vendor. */
  async setCommission(id: string, percent: number | null): Promise<VendorWithCounts> {
    this.authorize(PERMISSION.PRICING_WRITE);
    // Inside the tenant first: the id alone must not reach another tenant's vendor.
    await this.getRaw(id);
    return this.repository.update(id, { commissionPercent: percent });
  }

  /** What the platform owes a vendor for delivered orders: the desk's to read and to pay out. */
  async payout(id: string, since?: Date): Promise<PayoutSummary> {
    this.authorize(PERMISSION.VENDOR_READ);
    this.authorize(PERMISSION.PAYMENT_READ);
    const vendor = await this.getRaw(id);
    return this.repository.pendingPayout(vendor.id, since);
  }

  private async getRaw(id: string): Promise<VendorWithCounts> {
    const vendor = await this.repository.findById(id);
    if (vendor === null) throw new NotFoundError('Vendor', id);
    return vendor;
  }
}
