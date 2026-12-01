import {createClient} from "npm:@supabase/supabase-js@2.95.0";
const ORIGIN="https://happysugar-system.github.io";
const HEAD={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type,apikey","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(s:number,v:Record<string,unknown>)=>new Response(JSON.stringify(v),{status:s,headers:HEAD});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:HEAD});
 if(req.method!=="POST"||req.headers.get("origin")!==ORIGIN)return reply(403,{error:"Forbidden"});
 try{
 const b=await req.json();
 if(!["submit","prefill","confirm_intake"].includes(b.action)||typeof b.line_id_token!=="string"||
    b.line_id_token.length<100||b.line_id_token.length>8192)return reply(400,{error:"Invalid request"});
 const check=await fetch("https://api.line.me/oauth2/v2.1/verify",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({id_token:b.line_id_token,client_id:"2012058414"}),signal:AbortSignal.timeout(10000)});
 if(!check.ok)return reply(401,{error:"LINE認証を確認できませんでした"});
 const line=await check.json();
 if(line.iss!=="https://access.line.me"||String(line.aud)!=="2012058414"||!/^U[0-9a-fA-F]{32}$/.test(String(line.sub))||!Number.isFinite(line.exp)||line.exp<=Date.now()/1000)return reply(401,{error:"LINE認証が無効です"});
 const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:intake,error:intakeError}=await sb.from("gf_vehicle_fast_intake_jobs")
   .select("receipt_id,driver_id,intake_payload,registration_supplement").eq("line_user_id",line.sub)
   .eq("intake_status","accepted").not("driver_id","is",null)
   .order("accepted_at",{ascending:false}).order("receipt_id",{ascending:false}).limit(1).maybeSingle();
 // The existing form continues working during the backward-compatible migration rollout.
 if(intakeError && intakeError.code!=="42703")return reply(503,{error:"受付情報を取得できませんでした"});
 if(b.action==="prefill"){
   if(!intake)return reply(200,{intake:null});
   const profile:Record<string,string>={};
   const saved={...intake.intake_payload,...intake.registration_supplement};
   for(const field of ["name","kana","phone","email","company","area","referrer","guarantorName","guarantorPhone","guarantorEmail"]){
     if(typeof saved[field]==="string")profile[field]=saved[field];
   }
   return reply(200,{intake:{receipt:intake.receipt_id,profile}});
 }
 if(intake){
   if(b.action!=="confirm_intake"||b.receipt!==intake.receipt_id)
     return reply(409,{error:"最新の受付内容を確認してから登録してください"});
   const missing:Record<string,string>={};
   for(const [field,max] of Object.entries({kana:80,company:100,area:200,referrer:100,preferredContact:5})){
     const value=b.missing?.[field];
     if(value!=null&&(typeof value!=="string"||value.trim().length>max))return reply(400,{error:"入力内容を確認してください"});
     if(typeof value==="string")missing[field]=value.trim();
   }
   if(!["line","phone","email"].includes(missing.preferredContact)||
      (!intake.intake_payload.kana&&!intake.registration_supplement?.kana&&!/^[ァ-ヶー　 ]{1,80}$/.test(missing.kana||"")))
     return reply(400,{error:"フリガナと希望の連絡方法を確認してください"});
   const {data:confirmed,error}=await sb.rpc("gf_fast_confirm_driver_registration",{
     p_line:line.sub,p_receipt:intake.receipt_id,p_missing:missing
   });
   if(error)return reply(503,{error:"登録情報を保存できませんでした。もう一度お試しください"});
   if(!confirmed)return reply(409,{error:"登録情報の確認が必要です。GOLD FIRSTにお問い合わせください"});
   return reply(200,{received:true,status:"approved",message:"LINE連携が完了しました。"});
 }
 if(b.action!=="submit")return reply(409,{error:"本人確認済みの車両依頼が見つかりません"});
 const name=String(b.full_name||"").trim(),phone=String(b.phone_number||"").replace(/[\s\-()]/g,""),email=String(b.email||"").trim().toLowerCase();
 if(!name||name.length>80||(phone&&!/^0\d{9,10}$/.test(phone))||email.length>254||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return reply(400,{error:"入力内容を確認してください"});
 const normalize=(v:string)=>v.normalize("NFKC").replace(/\s/g,"").toLowerCase();
 const {data:drivers,error:de}=await sb.from("gf_driver_match_master_prod").select("driver_id,full_name,phone_number").not("driver_id","like","D8%").limit(1000);
 if(de)return reply(503,{error:"ドライバー情報を確認できませんでした"});
 const matches=(drivers||[]).filter(d=>normalize(d.full_name||"")===normalize(name));
 if(matches.length===0)return reply(409,{code:"DRIVER_NOT_READY",error:"登録情報がまだ見つかりません。受付直後の場合は少しお待ちください"});
 if(matches.length!==1)return reply(409,{code:"DRIVER_AMBIGUOUS",error:"氏名が一意に一致しません。管理者にお問い合わせください"});
 const driver=matches[0],id=driver.driver_id;
 const {data:others,error:oe}=await sb.from("gf_line_auth_role_links").select("line_user_id,subject_id").eq("role_type","driver").eq("status","active").or("subject_id.eq."+id+",line_user_id.eq."+line.sub);
 if(oe)return reply(503,{error:"紐付け状況を確認できませんでした"});
 if((others||[]).some(v=>v.line_user_id!==line.sub||v.subject_id!==id))return reply(409,{error:"既に別のLINEアカウントまたはDriverIDと連携されています。管理者にお問い合わせください"});
 const {data:claims,error:ce}=await sb.from("gf_driver_self_registration_staging").select("line_user_id,claimed_driver_id").eq("claimed_driver_id",id);
 if(ce)return reply(503,{error:"登録状況を確認できませんでした"});
 if((claims||[]).some(v=>v.line_user_id!==line.sub))return reply(409,{error:"既に別のLINEアカウントから登録されています"});
 const {data:existing,error:ee}=await sb.from("gf_driver_self_registration_staging").select("claimed_driver_id,status").eq("line_user_id",line.sub).maybeSingle();
 if(ee)return reply(503,{error:"登録状況を確認できませんでした"});
 if(existing&&existing.claimed_driver_id!==id)return reply(409,{error:"別のDriverIDで登録済みです"});
 if(existing?.status==="rejected")return reply(409,{error:"管理者にお問い合わせください"});
 const now=new Date().toISOString();
 const {error:ie}=await sb.from("gf_line_auth_identities").upsert({line_user_id:line.sub,last_verified_at:now},{onConflict:"line_user_id"});
 if(ie)return reply(503,{error:"LINE登録に失敗しました"});
 const {error:le}=await sb.from("gf_line_auth_role_links").upsert({line_user_id:line.sub,role_type:"driver",subject_id:id,status:"active",verified_at:now},{onConflict:"line_user_id,role_type,subject_id"});
 if(le)return reply(503,{error:"LINE連携に失敗しました"});
 const record={line_user_id:line.sub,claimed_driver_id:id,full_name:driver.full_name,phone_number:phone||null,email:email||null,status:"approved",updated_at:now};
 const {error:se}=await sb.from("gf_driver_self_registration_staging").upsert(record,{onConflict:"line_user_id"});
 if(se)return reply(503,{error:"登録情報の保存に失敗しました"});
 return reply(200,{received:true,status:"approved",message:"LINE連携が完了しました。お客様情報を登録してください。"});
 }catch(e){return reply(503,{error:"通信に失敗しました"});}
});
