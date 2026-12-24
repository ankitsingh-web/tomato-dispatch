import { Router } from 'express';
import { rateLimit } from '../../middleware/rateLimit.ts';
import { z } from 'zod';
import { authenticate, authorize, principal } from '../auth/auth.ts';
import { uuid } from '../../shared/validation.ts';
import { answerOrderQuestion } from './service.ts';

export const supportRouter=Router();
supportRouter.post('/ask',authenticate,authorize('customer','admin','restaurant','rider'),rateLimit('support',30,60),async(req,res)=>{
  const data=z.object({order_id:uuid,question:z.string().trim().min(1).max(1000)}).parse(req.body);
  res.json(await answerOrderQuestion(principal(req),data.order_id,data.question));
});
