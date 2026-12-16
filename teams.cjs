'use strict'
module.exports=async function teams({notifications,billing,sql,one,token,check,body,locked,root}){
  await sql(`
    CREATE TABLE IF NOT EXISTS cv_businesses(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner bigint NOT NULL REFERENCES cv_users(id) ON DELETE CASCADE,
      name text NOT NULL, original boolean NOT NULL DEFAULT false,
      revision text NOT NULL, workspace jsonb);
    CREATE UNIQUE INDEX IF NOT EXISTS cv_original ON cv_businesses(owner) WHERE original;
    CREATE UNIQUE INDEX IF NOT EXISTS cv_business_names ON cv_businesses(owner,lower(name));
    CREATE TABLE IF NOT EXISTS cv_members(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      business bigint NOT NULL REFERENCES cv_businesses(id) ON DELETE CASCADE,
      employee bigint NOT NULL REFERENCES cv_users(id) ON DELETE CASCADE,
      role text NOT NULL CHECK(role IN ('Editor','Viewer')),
      accepted boolean NOT NULL DEFAULT false, UNIQUE(business,employee));
    CREATE INDEX IF NOT EXISTS cv_employee ON cv_members(employee);
    ALTER TABLE cv_images ADD COLUMN IF NOT EXISTS business bigint REFERENCES cv_businesses(id);
  `)
  const valid=id=>typeof id==='string'&&/^[1-9]\d{0,17}$/.test(id)
  const eligible=u=>u&&u.id!==root&&!['staff','auditor','pending','suspended','archived'].some(k=>u.access_policy?.[k])
  const details=`SELECT b.id,b.name,b.owner,b.original,u.name AS username,u.access_policy,
    CASE WHEN b.owner=$1 THEN 'Owner' ELSE m.role END AS role,
    (b.owner=$1 OR m.accepted) AS accepted,
    CASE WHEN b.original THEN u.revision ELSE b.revision END AS revision
    FROM cv_businesses b JOIN cv_users u ON u.id=b.owner
    LEFT JOIN cv_members m ON m.business=b.id AND m.employee=$1
    WHERE (b.owner=$1 OR m.employee=$1)`
  async function list(actor){
    await sql("INSERT INTO cv_businesses(owner,name,original,revision) VALUES($1,'My business',true,$2) ON CONFLICT DO NOTHING",actor.id,token())
    const result=await sql(details+' ORDER BY b.original DESC,b.id',actor.id)
    const businesses=result.rows.filter(b=>eligible({id:b.owner,access_policy:b.access_policy})).map(b=>({
      id:b.id,name:b.name,owner:b.username,role:b.role,accepted:b.accepted,home:b.original&&b.owner===actor.id
    }))
    const members=await sql(`SELECT m.business,u.name,m.role,m.accepted FROM cv_members m
      JOIN cv_users u ON u.id=m.employee JOIN cv_businesses b ON b.id=m.business WHERE b.owner=$1 ORDER BY u.name`,actor.id)
    return {businesses,members:members.rows}
  }
  async function manage(actor,req){
    check(eligible(actor),403,'A seller account is required.')
    if(req.method==='GET')return list(actor)
    const {action,business,name,role}=await body(req,2048)||{}
    const create=action==='create'
    check(create||valid(business),400,'Choose a business.')
    const target=create?actor:await one('SELECT owner AS id FROM cv_businesses WHERE id=$1',business)
    check(target,403,'Business unavailable.')
    return locked(target.id,async(_,q)=>{
      const log=event=>q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',target.id,event)
      if(create){
        await billing.capacity(actor.id,'businesses',q)
        check(typeof name==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} .&_-]{0,59}$/u.test(name.trim())&&name.trim().toLowerCase()!=='my business',400,'Choose a unique business name of 1–60 letters, numbers, spaces or . & _ -')
        const row=(await q('INSERT INTO cv_businesses(owner,name,revision) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',actor.id,name.trim(),token())).rows[0]
        check(row,409,'You already have a business with this name.')
        await log('Business created · '+name.trim())
        return row
      }
      const b=(await q(details+' AND b.id=$2',actor.id,business)).rows[0]
      check(b&&eligible({id:b.owner,access_policy:b.access_policy}),403,'Business unavailable.')
      if(action==='accept'||action==='decline'||action==='leave'){
        check(b.role!=='Owner'&&b.accepted===(action==='leave'),403,'Invitation or membership unavailable.')
        await q(action==='accept'?'UPDATE cv_members SET accepted=true WHERE business=$1 AND employee=$2':'DELETE FROM cv_members WHERE business=$1 AND employee=$2',business,actor.id)
        await log(b.name+' · '+actor.name+' · '+action)
        return {ok:true}
      }
      check(b.role==='Owner',403,'Only the owner can manage the team.')
      check(['invite','role','remove'].includes(action)&&typeof name==='string'&&(action==='remove'||['Editor','Viewer'].includes(role)),400,'Check the username and role.')
      if(action==='invite')await billing.capacity(actor.id,'seats',q)
      const employee=(await q('SELECT id,name,access_policy FROM cv_users WHERE name=$1',name.trim().toLowerCase())).rows[0]
      check(employee&&employee.id!==actor.id&&(action==='remove'||eligible(employee)),400,'Choose another active seller username.')
      const args=[business,employee.id]
      const result=action==='remove'?await q('DELETE FROM cv_members WHERE business=$1 AND employee=$2',...args):
        await q(action==='invite'?'INSERT INTO cv_members(business,employee,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING':'UPDATE cv_members SET role=$3 WHERE business=$1 AND employee=$2',...args,role)
      check(result.rowCount,409,'Team changed or already invited. Refresh the team.')
      if(action==='invite')await notifications.add(q,employee.id,'Team','Business invitation',actor.name+' invited you to '+b.name+' as '+role+'. Open Businesses and team to respond.')
      await log(b.name+' · '+action+' · '+employee.name+(action==='remove'?'':' · '+role))
      return {ok:true}
    })
  }
  async function resolve(actor,id,write=false,query=sql){
    check(eligible(actor)&&valid(id),403,'Business unavailable.')
    const b=(await query(details+' AND b.id=$2',actor.id,id)).rows[0]
    check(b?.accepted&&eligible({id:b.owner,access_policy:b.access_policy}),403,'Business access ended.')
    check(!write||b.role!=='Viewer',403,'Viewers have read-only access.')
    return b
  }
  return {manage,resolve,list}
}
