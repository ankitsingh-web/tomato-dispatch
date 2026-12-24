import { db, one } from '../../infrastructure/db.ts';
import { ApiError } from '../../middleware/errors.ts';
import { canRead, type Order } from '../orders/model.ts';
import type { Principal } from '../auth/auth.ts';
import { getLocation } from '../riders/location.ts';
import { etaSeconds } from './eta.ts';

export async function orderContext(id:string,actor:Principal) {
  const order=await one<Order>(db,'SELECT * FROM orders WHERE id=$1',[id]);
  if(!order)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
  canRead(order,actor);
  const terminal=order.status==='DELIVERED'||order.status==='CANCELLED';
  const location=order.rider_id&&!terminal?await getLocation(order.rider_id):null;
  const eta=order.status==='DELIVERED'?0:location?etaSeconds(location,
    {lat:order.pickup_lat,lng:order.pickup_lng},{lat:order.delivery_lat,lng:order.delivery_lng},order.status==='PICKED_UP'):null;
  return {
    order_id:order.id,status:order.status,payment_status:order.payment_status,
    rider_id:order.rider_id,rider_location:location,location,
    eta_seconds:eta,eta_minutes:eta===null?null:Math.ceil(eta/60),
    updated_at:order.updated_at,created_at:order.created_at,ready_at:order.ready_at,
    picked_up_at:order.picked_up_at
  };
}
export type TrackingContext=Awaited<ReturnType<typeof orderContext>>;
