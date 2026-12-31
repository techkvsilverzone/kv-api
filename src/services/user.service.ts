import { UserRepository, AddressData } from '../repositories/user.repository';
import { IAddress } from '../domain/user';
import { CouponRepository } from '../repositories/coupon.repository';
import { StallConfigRepository } from '../repositories/stallConfig.repository';
import { AppError, EMAIL_IN_USE_MESSAGE } from '../utils/appError';
import { generateToken } from '../utils/jwt';
import { toUserResponse, toAddressResponse, userIdFromReferralCode } from '../utils/userResponse';
import { toIndianMobile, isIndianMobile } from '../utils/phone';
import bcrypt from 'bcryptjs';
import { walletService } from './wallet.service';
import { NO_EMAIL_DOMAIN } from '../utils/email';
import crypto from 'crypto';

export class UserService {
  private userRepository: UserRepository;
  private couponRepository: CouponRepository;
  private stallConfigRepository: StallConfigRepository;

  constructor() {
    this.userRepository = new UserRepository();
    this.couponRepository = new CouponRepository();
    this.stallConfigRepository = new StallConfigRepository();
  }

  public async signup(data: any) {
    if (!data?.password) {
      throw new AppError('Password is required', 400);
    }
    // Item 1: phone is required at signup so a verification code has somewhere to go —
    // matches the address-book phone rule used everywhere else in this codebase.
    data.phone = toIndianMobile(data?.phone);
    if (!isIndianMobile(data.phone)) {
      throw new AppError('phone must be a valid 10-digit Indian mobile number', 400);
    }

    const existingUser = await this.userRepository.findByEmail(data.email);
    if (existingUser) {
      throw new AppError(EMAIL_IN_USE_MESSAGE, 409);
    }

    // Offline-stall registration is server-gated: even if a client claims
    // stallEvent=true, it's only honoured while the admin toggle is active.
    const stallConfig = await this.stallConfigRepository.getConfig();
    const stallEventHonoured = stallConfig.active && data.stallEvent === true;

    const user = await this.userRepository.create({
      ...data,
      isStallRegistration: stallEventHonoured,
      referredByPhone: await this.resolveReferrer(data, data.phone),
    });
    const token = generateToken(user._id.toString());

    let promoCoupon: string | undefined;
    if (stallEventHonoured) {
      const expiryDate = new Date();
      expiryDate.setMonth(expiryDate.getMonth() + 3);
      const code = `STALL${user._id.toString().slice(-6).toUpperCase()}`;
      const coupon = await this.couponRepository.create({
        code,
        discountType: 'percentage',
        discountValue: 10,
        minOrderAmount: 0,
        maxUses: 1,
        expiryDate,
        isActive: true,
      });
      promoCoupon = coupon.code;
    }

    const joiningBonus = await walletService.grantJoiningBonus(user);

    return {
      user: toUserResponse(user),
      token,
      ...(promoCoupon ? { promoCoupon } : {}),
      ...(joiningBonus > 0 ? { joiningBonus } : {}),
    };
  }

  /**
   * The referrer's mobile for a new account: from `referralCode` (code or link, KV<id>) when it
   * names an active customer, else a typed `referredByPhone`. An unknown code is ignored, not an error,
   * so a stale link never blocks signing up. Never the new customer's own number.
   */
  private async resolveReferrer(data: any, ownPhone: string): Promise<string | null> {
    const referrerId = userIdFromReferralCode(data?.referralCode);
    let phone = '';
    if (referrerId) {
      const referrer = await this.userRepository.findById(referrerId);
      if (referrer?.isActive && referrer.phone) phone = toIndianMobile(referrer.phone);
    }
    if (!phone && data?.referredByPhone) {
      phone = toIndianMobile(data.referredByPhone);
      if (!isIndianMobile(phone)) throw new AppError('Referrer mobile must be a valid 10-digit Indian mobile number', 400);
    }
    return phone && phone !== ownPhone ? phone : null;
  }

  public async login(data: any) {
    const { email, password } = data;
    const user = await this.userRepository.findByEmail(email);

    const isPasswordValid =
      !!user?.passwordHash && !!password && (await bcrypt.compare(password, user.passwordHash));

    if (!user || !isPasswordValid) {
      throw new AppError('Invalid email or password', 401);
    }

    const token = generateToken(user._id.toString());
    return { user: toUserResponse(user), token };
  }

  public async getProfile(userId: string) {
    const user = await this.userRepository.findById(userId);
    if (!user) throw new AppError('User not found', 404);
    return toUserResponse(user);
  }

  public async updateProfile(userId: string, data: any) {
    if (data?.maritalStatus !== undefined) {
      const status = String(data.maritalStatus ?? '').toUpperCase();
      if (status && status !== 'SINGLE' && status !== 'MARRIED') {
        throw new AppError('Marital status must be Single or Married', 400);
      }
      data.maritalStatus = status || null;
      // A single customer has no wedding anniversary to wish.
      if (status === 'SINGLE') data.anniversaryDate = null;
    }
    for (const key of ['dateOfBirth', 'anniversaryDate']) {
      if (data?.[key] === '') data[key] = null;
    }
    if (data?.phone) {
      data.phone = toIndianMobile(data.phone);
      if (!isIndianMobile(data.phone)) {
        throw new AppError('phone must be a valid 10-digit Indian mobile number', 400);
      }
    }
    if (data?.referredByPhone !== undefined) {
      // Admin/staff set or clear the referrer by hand ('' clears it).
      const ref = data.referredByPhone ? toIndianMobile(data.referredByPhone) : '';
      if (ref && !isIndianMobile(ref)) {
        throw new AppError('Referrer mobile must be a valid 10-digit Indian mobile number', 400);
      }
      data.referredByPhone = ref || null;
    }
    const user = await this.userRepository.update(userId, data);
    if (!user) throw new AppError('User not found', 404);
    return toUserResponse(user);
  }

  /**
   * Owner (2026-12-23): admin/staff add a customer at the shop. Mobile is required and must be
   * new; email is optional. There is no password: the customer signs in with a code sent to the mobile.
   */
  public async addCustomerByShop(data: any) {
    const name = String(data?.name ?? '').trim().replace(/\s+/g, ' ');
    if (name.length < 2) throw new AppError('Enter the customer\'s name', 400);
    const phone = toIndianMobile(data?.phone);
    if (!isIndianMobile(phone)) throw new AppError('Enter a valid 10-digit Indian mobile number', 400);
    if (await this.userRepository.findByPhone(phone)) {
      throw new AppError('A customer with this mobile number already exists', 409);
    }
    const typedEmail = String(data?.email ?? '').trim().toLowerCase();
    if (typedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typedEmail)) {
      throw new AppError('Enter a valid email address, or leave it empty', 400);
    }
    if (typedEmail && (await this.userRepository.findByEmail(typedEmail))) {
      throw new AppError('A customer with this email already exists', 409);
    }

    const user = await this.userRepository.create({
      name,
      email: typedEmail || `${phone}@${NO_EMAIL_DOMAIN}`,
      // Nobody knows this password; the customer signs in with a mobile code (or resets it by email).
      password: crypto.randomBytes(24).toString('hex'),
      phone,
    });
    await walletService.grantJoiningBonus(user);
    const extras: Record<string, unknown> = {};
    for (const key of ['dateOfBirth', 'maritalStatus', 'anniversaryDate']) {
      if (data?.[key]) extras[key] = data[key];
    }
    if (Object.keys(extras).length) return this.updateProfile(user._id.toString(), extras);
    return toUserResponse(user);
  }

  /**
   * Owner (2026-12-31): admin accounts are never edited from the admin panel, not even by another
   * admin. Their owner changes their own details on their Profile page.
   */
  public async adminUpdateUser(userId: string, data: any) {
    await this.requireNotAdminAccount(userId);
    return this.updateProfile(userId, data);
  }

  private async requireNotAdminAccount(userId: string) {
    const target = await this.userRepository.findById(userId);
    if (!target) throw new AppError('User not found', 404);
    if (target.isAdmin || target.role === 'admin') {
      throw new AppError('Admin accounts cannot be changed from the admin panel', 403);
    }
  }

  /** Staff editing a customer from the admin panel: contact details only, never another staff/admin. */
  public async staffUpdateCustomer(userId: string, data: any) {
    const target = await this.userRepository.findById(userId);
    if (!target) throw new AppError('User not found', 404);
    if (target.isAdmin || target.role === 'staff') {
      throw new AppError('Only an admin can edit staff or admin accounts', 403);
    }
    const STAFF_EDITABLE = ['name', 'email', 'phone', 'dateOfBirth', 'anniversaryDate', 'maritalStatus', 'referredByPhone'] as const;
    const changes: Record<string, unknown> = {};
    for (const key of STAFF_EDITABLE) {
      if (data?.[key] !== undefined) changes[key] = data[key];
    }
    return this.updateProfile(userId, changes);
  }

  /**
   * A customer editing their own account (`PUT /users/me`). Only these fields are theirs to
   * set — `isAdmin`, `role`, `isActive`, `phoneVerified` and `passwordHash` must never pass
   * through. A changed number must be verified again.
   */
  public async updateOwnProfile(userId: string, data: any) {
    const SELF_EDITABLE = ['name', 'email', 'phone', 'dateOfBirth', 'anniversaryDate', 'maritalStatus'] as const;
    const changes: Record<string, unknown> = {};
    for (const key of SELF_EDITABLE) {
      if (data?.[key] !== undefined) changes[key] = data[key];
    }

    if (changes.phone !== undefined && !String(changes.phone ?? '').trim()) {
      throw new AppError('Mobile number is required', 400);
    }
    if (changes.phone !== undefined) {
      const current = await this.userRepository.findById(userId);
      if (current && toIndianMobile(changes.phone) !== toIndianMobile(current.phone)) {
        changes.phoneVerified = false;
      }
    }
    return this.updateProfile(userId, changes);
  }

  public async getAllUsers() {
    const users = await this.userRepository.findAll();
    return users.map(toUserResponse);
  }

  /** Admin-only. Deactivates rather than hard-deletes — preserves referential
   * integrity for the user's existing orders/returns/savings history, and
   * findByEmail/findAll already filter on isActive so the account effectively
   * disappears (can no longer log in or appear in customer lists). */
  public async deleteUser(userId: string) {
    await this.requireNotAdminAccount(userId);
    const user = await this.userRepository.update(userId, { isActive: false });
    if (!user) throw new AppError('User not found', 404);
    return toUserResponse(user);
  }

  // ── Address book ─────────────────────────────────────────────────────

  private toAddressResponse(a: IAddress) {
    return toAddressResponse(a);
  }

  private buildAddressData(data: any, partial: boolean): AddressData {
    const required = ['firstName', 'lastName', 'address', 'city', 'state', 'pincode', 'phone'];
    for (const field of required) {
      const provided = data[field] !== undefined;
      if (partial && !provided) continue;
      if (!provided || !String(data[field]).trim()) {
        throw new AppError(`${field} is required`, 400);
      }
    }
    if (data.pincode !== undefined && !/^\d{6}$/.test(String(data.pincode).trim())) {
      throw new AppError('pincode must be a 6-digit number', 400);
    }
    if (data.phone !== undefined && !/^[6-9]\d{9}$/.test(String(data.phone).trim())) {
      throw new AppError('phone must be a valid 10-digit Indian mobile number', 400);
    }

    const out: any = {};
    for (const field of [...required, 'label']) {
      if (data[field] !== undefined) out[field] = String(data[field]).trim();
    }
    if (data.isDefault !== undefined) out.isDefault = Boolean(data.isDefault);
    return out as AddressData;
  }

  public async getAddresses(userId: string) {
    const addresses = await this.userRepository.getAddresses(userId);
    return addresses.map((a) => this.toAddressResponse(a));
  }

  public async addAddress(userId: string, data: any) {
    const payload = this.buildAddressData(data, false);
    const address = await this.userRepository.addAddress(userId, payload);
    if (!address) throw new AppError('User not found', 404);
    return this.toAddressResponse(address);
  }

  public async updateAddress(userId: string, addressId: string, data: any) {
    const payload = this.buildAddressData(data, true);
    if (Object.keys(payload).length === 0) {
      throw new AppError('No valid fields provided for update', 400);
    }
    const address = await this.userRepository.updateAddress(userId, addressId, payload);
    if (!address) throw new AppError('Address not found', 404);
    return this.toAddressResponse(address);
  }

  public async deleteAddress(userId: string, addressId: string) {
    const deleted = await this.userRepository.deleteAddress(userId, addressId);
    if (!deleted) throw new AppError('Address not found', 404);
  }

  /**
   * Owner (2026-12-31): admin/staff manage a customer's saved addresses from the admin panel
   * (the default one is the primary address printed on bills). Customers only, never staff/admin.
   */
  public async shopSaveAddress(customerId: string, data: any, addressId?: string) {
    await this.requireCustomerAccount(customerId);
    return addressId ? this.updateAddress(customerId, addressId, data) : this.addAddress(customerId, data);
  }

  public async shopDeleteAddress(customerId: string, addressId: string) {
    await this.requireCustomerAccount(customerId);
    await this.deleteAddress(customerId, addressId);
  }

  private async requireCustomerAccount(userId: string) {
    const target = await this.userRepository.findById(userId);
    if (!target) throw new AppError('Customer not found', 404);
    if (target.isAdmin || target.role === 'admin' || target.role === 'staff') {
      throw new AppError('Staff and admin accounts cannot be changed from the admin panel', 403);
    }
  }

  public async changePassword(requesterUserId: string, targetUserId: string, newPassword: string) {
    if (!newPassword || typeof newPassword !== 'string' || newPassword.trim().length < 6) {
      throw new AppError('New password must be at least 6 characters', 400);
    }

    const requester = await this.userRepository.findById(requesterUserId);
    if (!requester) {
      throw new AppError('Requesting user not found', 401);
    }

    const canChange = requester._id.toString() === targetUserId || requester.isAdmin;
    if (!canChange) {
      throw new AppError('You are not allowed to change this user password', 403);
    }

    const targetUser = await this.userRepository.findById(targetUserId);
    if (!targetUser) {
      throw new AppError('Target user not found', 404);
    }
    if (requester._id.toString() !== targetUserId && (targetUser.isAdmin || targetUser.role === 'admin')) {
      throw new AppError('Admin accounts cannot be changed from the admin panel', 403);
    }

    await this.userRepository.update(targetUserId, { password: newPassword.trim() });
    return { message: 'Password updated successfully' };
  }
}
