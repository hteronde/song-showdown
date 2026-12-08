import { memberInput } from './admin-pages.mjs';
import { validateInvitationChanges } from './admin-invitation-response.mjs';
import { saveBracketRoles, commissionerRequiredMessage } from './bracket-roles.mjs';
import {saveParticipantEmails} from './participant-emails.mjs';
const fail=(status,message)=>Object.assign(new Error(message),{status});
export async function saveBracketParticipants(c,{bracketId,groupId,userId,input,canAssignRoles=false}) {
  const ids=input.participantIds;
  if (!canAssignRoles && input.invitationChanges !== undefined &&
      (!Array.isArray(input.invitationChanges) || input.invitationChanges.length)) {
    throw fail(403,'Only a super user can change invitation statuses.');
  }
  const newParticipant=input.newParticipant === undefined ? null : memberInput({
    displayName:input.newParticipant?.displayName,
    email:input.newParticipant?.email,
    user_role:'viewer'
  });
  if (!canAssignRoles && input.changes?.length) throw fail(403,'Only a super user can change account email addresses.');
  if(!Array.isArray(ids)||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length)throw fail(400,'Choose valid participants.');
  if(bracketId) {
    const [brackets]=await c.execute('SELECT bracket_id FROM brackets WHERE bracket_id=? AND group_id=? FOR UPDATE',[bracketId,groupId]);
    if(!brackets.length)throw fail(404,'Bracket not found.');
  }else{
    const title=String(input.title??'').trim(),theme=String(input.artist??'').trim();
    if(!theme||title.length>160||theme.length>160)throw fail(400,'Enter a Theme before saving participants. Title and Theme can each be up to 160 characters.');
    const [created]=await c.execute("INSERT INTO brackets (group_id,created_by_user_id,title,artist,status) VALUES (?,?,?,?,'draft')",[groupId,userId,title,theme]);bracketId=Number(created.insertId);
  }
  const invitationChanges=await validateInvitationChanges(c,bracketId,ids,input.invitationChanges);
  if (!ids.length) throw fail(400,commissionerRequiredMessage);
  const [members]=await c.execute(`SELECT user_id FROM users WHERE group_id=? AND user_id IN (${ids.map(()=>'?').join(',')})`,[groupId,...ids]);
  if(members.length!==ids.length)throw fail(403,'One or more participants do not belong to your group.');
  if (newParticipant && !canAssignRoles) {
    const [managers]=await c.execute(
      "SELECT user_id FROM bracket_members WHERE bracket_id=? AND user_id=? AND bracket_role='commissioner' AND invitation_status='accepted' FOR UPDATE",
      [bracketId,userId]);
    if (!managers.length) throw fail(403,'Only a super user or an accepted commissioner can add a participant.');
  }
  const updated=input.changes?.length?await saveParticipantEmails(c,groupId,{changes:input.changes}):{members:[]};
  let addedParticipant;
  if (newParticipant) {
    const {displayName,email}=newParticipant;
    const [created]=await c.execute("INSERT INTO users (group_id,display_name,email,user_role) VALUES (?,?,?,'viewer')",[groupId,displayName,email]);
    addedParticipant={userId:Number(created.insertId),displayName,email};
    ids.push(addedParticipant.userId);
  }
  await c.execute(`DELETE FROM bracket_members WHERE bracket_id=? AND user_id NOT IN (${ids.map(()=>'?').join(',')})`,[bracketId,...ids]);
  for(const id of ids)await c.execute('INSERT IGNORE INTO bracket_members (bracket_id,group_id,user_id,non_finale_participant,finale_participant,invitation_status) VALUES (?,?,?,TRUE,TRUE,\'pending\')',[bracketId,groupId,id]);
  await saveBracketRoles(c,bracketId,ids,input.participantRoles,canAssignRoles);
  for(const change of invitationChanges)await c.execute("UPDATE bracket_members SET invitation_status=?,invitation_responded_at=NOW(6) WHERE bracket_id=? AND user_id=?",[change.status,bracketId,change.userId]);
  const [roles] = await c.execute('SELECT user_id AS userId,bracket_role FROM bracket_members WHERE bracket_id=?',[bracketId]);
  await c.execute("UPDATE brackets SET draft_settings=CASE WHEN draft_settings IS NULL THEN NULL ELSE JSON_SET(draft_settings,'$.participantIds',CAST(? AS JSON),'$.participantRoles',CAST(? AS JSON)) END WHERE bracket_id=?",[JSON.stringify(ids),JSON.stringify(Object.fromEntries(roles.map(member=>[member.userId,member.bracket_role]))),bracketId]);
  const statusNotifications=[];
  for(const change of invitationChanges) {
    const [rows]=await c.execute("SELECT u.email,b.title,b.artist FROM users u JOIN brackets b ON b.group_id=u.group_id WHERE b.bracket_id=? AND u.user_id=? AND b.status<>'draft'",[bracketId,change.userId]);
    if(rows[0])statusNotifications.push({...rows[0],bracketId,previousStatus:change.previousStatus??'Not invited yet',status:change.status});
  }
  return {bracketId,participantIds:ids,members:updated.members,...(addedParticipant ? {addedParticipant} : {}),statusNotifications};
}
