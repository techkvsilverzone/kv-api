import { Router, Request, Response } from 'express';
import { AppError } from '../utils/appError';
import { sendContactUsEmail } from '../utils/emailNotifications';
import Logger from '../utils/logger';

const router = Router();

/**
 * @openapi
 * /contact:
 *   post:
 *     summary: Send contact enquiry
 *     tags: [Misc]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, subject, message]
 *             properties:
 *               name: { type: string }
 *               email: { type: string }
 *               subject: { type: string, description: 'order | customize | product | savings | other (shown as its label), or free text' }
 *               message: { type: string }
 *               phone: { type: string, description: 'Optional mobile, shown in the shop email' }
 *     responses:
 *       200:
 *         description: Message sent successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/MessageResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       502:
 *         description: Failed to send message
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
// The web and app send these keys from their Subject list; the shop's email shows the label.
const CONTACT_SUBJECTS: Record<string, string> = {
  order: 'Order Inquiry',
  customize: 'Customize Product',
  product: 'Product Question',
  savings: 'Savings Scheme',
  other: 'Other',
};

router.post('/contact', async (req: Request, res: Response) => {
  const { name, email, subject, message, phone } = req.body || {};

  if (!name || !email || !subject || !message) {
    throw new AppError('name, email, subject and message are required', 400);
  }

  try {
    await sendContactUsEmail({
      name: String(name),
      email: String(email),
      subject: CONTACT_SUBJECTS[String(subject)] ?? String(subject),
      message: String(message),
      phone: phone ? String(phone).slice(0, 20) : undefined,
    });
    res.status(200).json({ message: 'Message sent successfully' });
  } catch (error) {
    Logger.error(`Contact email failed: ${error instanceof Error ? error.message : String(error)}`);
    throw new AppError('Failed to send message', 502);
  }
});

export default router;
