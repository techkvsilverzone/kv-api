import { UserRepository } from '../repositories/user.repository';
import { sendBirthdayWish, sendAnniversaryWish } from '../utils/whatsapp';
import Logger from '../utils/logger';
import { walletService } from './wallet.service';

const isSameMonthDay = (date: Date, now: Date): boolean =>
  date.getUTCMonth() === now.getUTCMonth() && date.getUTCDate() === now.getUTCDate();

/**
 * Daily WhatsApp birthday and wedding-anniversary wishes. Only month/day are
 * compared — the year on `dateOfBirth`/`anniversaryDate` is irrelevant. Meant
 * to run once a day (see server.ts).
 */
export class BirthdayWishService {
  private userRepository = new UserRepository();

  public async runDailyWishes(now: Date = new Date()): Promise<{ birthdays: number; anniversaries: number }> {
    const candidates = await this.userRepository.findCelebrationCandidates();

    let birthdays = 0;
    let anniversaries = 0;

    for (const user of candidates) {
      if (!user.phone) continue;

      if (user.dateOfBirth && isSameMonthDay(new Date(user.dateOfBirth), now)) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await sendBirthdayWish(user.phone, user.name);
          // eslint-disable-next-line no-await-in-loop
          await walletService.creditCelebration(user._id, 'BIRTHDAY');
          birthdays++;
        } catch (error) {
          Logger.error(`[birthday-wish] send failed for ${user._id}: ${String(error)}`);
        }
      }

      // Owner (2026-12-31): anniversaries only for married customers (older rows have no status yet).
      if (user.maritalStatus !== 'SINGLE' && user.anniversaryDate && isSameMonthDay(new Date(user.anniversaryDate), now)) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await sendAnniversaryWish(user.phone, user.name);
          // eslint-disable-next-line no-await-in-loop
          await walletService.creditCelebration(user._id, 'ANNIVERSARY');
          anniversaries++;
        } catch (error) {
          Logger.error(`[anniversary-wish] send failed for ${user._id}: ${String(error)}`);
        }
      }
    }

    Logger.info(`[birthday-wish] daily run complete — ${birthdays} birthdays, ${anniversaries} anniversaries`);
    return { birthdays, anniversaries };
  }
}
