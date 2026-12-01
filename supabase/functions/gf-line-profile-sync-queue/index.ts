import {createClient} from "npm:@supabase/supabase-js@2.57.0";
const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
Deno.serve(async(req)=>{
 const secret=Deno.env.get("GF_CONTACT_SYNC_TOKEN")||"";
 const token=req.headers.get("x-gf-sync-token")||"";
 const a=new TextEncoder().encode(secret),b=new TextEncoder().encode(token);
 if(secret.length<32||a.length!==b.length)return reply(401,{error:"Unauthorized"});
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];if(diff)return reply(401,{error:"Unauthorized"});
 const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 if(req.method==="GET"){
  const {data:queue,error}=await db.from("gf_line_driver_profile_sync_queue").select("driver_id,updated_at").is("synced_at",null).order("updated_at",{ascending:true}).limit(20);
  if(error)return reply(503,{error:"Queue unavailable"});
  const requests=[];
  for(const item of queue||[]){
   const [master,settings,links]=await Promise.all([
    db.from("gf_driver_match_master_prod").select("driver_id,phone_number,email").eq("driver_id",item.driver_id).maybeSingle(),
    db.from("gf_line_driver_profile_settings").select("name_kana,referral_source,company_name,operating_area,emergency_contact_name,emergency_contact_phone,setup_completed").eq("driver_id",item.driver_id).maybeSingle(),
    db.from("gf_line_auth_role_links").select("line_user_id").eq("subject_id",item.driver_id).eq("role_type","driver").eq("status","active").limit(2)
   ]);
   if(master.error||settings.error||links.error)return reply(503,{error:"Source unavailable"});
   if(!master.data||!settings.data?.setup_completed||links.data?.length!==1)continue;
   requests.push({driver_id:item.driver_id,updated_at:item.updated_at,phone_number:master.data.phone_number,email:master.data.email,name_kana:settings.data.name_kana,referral_source:settings.data.referral_source,company_name:settings.data.company_name,operating_area:settings.data.operating_area,operating_area,emergency_contact_name:settings.data.emergency_contact_name,emergency_contact_phone:settings.data.emergency_contact_phone});
  }
  return reply(200,{status:"ok",requests});
 }
 if(req.method==="POST"){
  let b:any;try{b=await req.json()}catch{return reply(400,{error:"Invalid JSON"})}
  if(!/^D[0-9]{6}$/.test(String(b.driver_id||""))||typeof b.updated_at!=="string"||!["applied","conflict"].includes(b.result))return reply(400,{error:"Invalid acknowledgement"});
  const now=new Date().toISOString();
  const patch=b.result==="applied"?{synced_at:now,last_error:null}:{last_error:String(b.error||"Conflict").slice(0,200)};
  const {data,error}=await db.from("gf_line_driver_profile_sync_queue").update(patch).eq("driver_id",b.driver_id).eq("updated_at",b.updated_at).is("synced_at",null).select("driver_id").maybeSingle();
  if(error)return reply(503,{error:"Ack unavailable"});
  return reply(200,{status:data?"recorded":"stale_or_already_recorded"});
 }
 return reply(405,{error:"Method not allowed"});
});
