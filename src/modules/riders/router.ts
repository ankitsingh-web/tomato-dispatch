import { Router } from 'express';
import { rateLimit } from '../../middleware/rateLimit.ts';
import { db, one } from '../../infrastructure/db.ts';
import { authenticate, authorize, requireSelf } from '../auth/auth.ts';
import { coordinates, uuid } from '../../shared/validation.ts';
import { ApiError } from '../../middleware/errors.ts';
import { recordLocation } from './location.ts';
import { acceptOffer } from '../dispatch/service.ts';

export const ridersRouter=Router();
ridersRouter.use(authenticate,authorize('rider','admin'));
ridersRouter.post('/:id/location',rateLimit('location',60,60),async(req,res)=>{
  const id=uuid.parse(req.params.id);
  requireSelf(req,id);
  const coords=coordinates.parse(req.body);
  // Rider tokens are minted only after their durable rider row is created.
  if(req.res!.locals.actor.role==='admin'&&!await one(db,'SELECT id FROM riders WHERE id=$1',[id]))
    throw new ApiError(404,'RIDER_NOT_FOUND','Rider not found');
  res.json(await recordLocation(id,coords));
});
ridersRouter.get('/:id/offers',async(req,res)=>{
  const id=uuid.parse(req.params.id);
  requireSelf(req,id);
  const result=await db.query("SELECT id AS offer_id,order_id FROM rider_offers WHERE rider_id=$1 AND status='PENDING' AND expires_at>clock_timestamp() ORDER BY expires_at",[id]);
  res.json({offers:result.rows});
});
ridersRouter.post('/:id/offers/:offerId/accept',async(req,res)=>{
  const id=uuid.parse(req.params.id),offerId=uuid.parse(req.params.offerId);
  requireSelf(req,id);
  res.json(await acceptOffer(id,offerId));
});
