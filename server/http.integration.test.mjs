import {finalizeClosedMatchups} from './session-progression.mjs';
import {randomizeReadyRounds} from './round-randomization.mjs';
import {sendBracketEmail} from './bracket-email.mjs';
import { processSessionEmails } from './session-emails.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { schemaStatements, disposableMysql } from './test-support/disposable-mysql.mjs';
import { createApiServer } from './api-server.mjs';
import { coverKey, loadCoverColors } from './cover-art-colors.mjs';
import { sendBracketInvitations } from './bracket-invitations.mjs';
import { hashPassword, verifyPassword } from './passwords.mjs';

const enabled = process.env.HTTP_DB_TESTS === '1';
test('HTTP + disposable MySQL integration', {skip: !enabled, timeout: 120000}, async t => {
  const db = await disposableMysql();
  const customEmails=[];
  const statusNotifications=[];
  let failStatusNotification=false;
  const app = createApiServer({pool: db.pool, sendCustomEmail:(pool,id,input)=>sendBracketEmail(pool,id,input,{env:{APP_URL:'https://example.com',RESEND_API_KEY:'test-only',EMAIL_FROM:'test@example.com'},pause:async()=>{},deliver:async message=>{customEmails.push(message);}}), sendInvitations: async () => ({sent:0,failed:0}),sendStatusNotifications:async changes=>{
    if(failStatusNotification)throw new Error('Test email provider failure');
    for(const change of changes) {
      const [[member]]=await db.pool.execute('SELECT bm.invitation_status FROM bracket_members bm JOIN users u ON u.user_id=bm.user_id WHERE bm.bracket_id=? AND u.email=?',[change.bracketId,change.email]);
      assert.equal(member.invitation_status,change.status,'Notification must follow database commit');
      statusNotifications.push(change);
    }
    return {sent:changes.length,failed:0};
  }});
  try {
    await new Promise((resolve,reject) => {app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
    const base = `http://127.0.0.1:${app.server.address().port}`;
    async function http(path, {cookie, method='GET', body} = {}) {
      const response = await fetch(base+path,{method,signal:AbortSignal.timeout(15000),headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
      return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};
    }
    const password='Integration password 123';
    const passwordHash=await hashPassword(password);
    const groups=[];
    for(let i=0;i<2;i++) {
      const [group]=await db.pool.execute('INSERT INTO user_groups (name) VALUES (?)',[`Integration group ${i}`]);
      const groupId=Number(group.insertId),users=[];
      for(const user_role of ['super','viewer']) {
        const email=`${user_role}-${i}@integration.example`;
        const [user]=await db.pool.execute('INSERT INTO users (group_id,email,display_name,user_role,password_hash) VALUES (?,?,?,?,?)',[groupId,email,`${user_role} ${i}`,user_role,passwordHash]);
        const login=await http('/api/auth/login',{method:'POST',body:{username:email,password}});
        assert.equal(login.status,200);assert.ok(login.cookie);assert.match(login.headers.get('set-cookie'),/HttpOnly/);
        users.push({id:Number(user.insertId),email,cookie:login.cookie});
      }
      groups.push({id:groupId,owner:users[0],member:users[1]});
    }
    let sequence=0;
    async function bracket(group,{complete=false,anonymous=false,finale=false}={}) {
      const [created]=await db.pool.execute("INSERT INTO brackets (group_id,created_by_user_id,title,artist,status,start_at,completed_at,anonymous,session_duration_minutes,tiebreaker_option,finale_at,finale_start_round) VALUES (?,?,?,?,?,DATE_SUB(NOW(),INTERVAL 1 HOUR),?,?,NULL,'random',?,?)",[group.id,group.owner.id,`Test bracket ${++sequence}`,'Test artist',complete?'complete':'active',complete?new Date():null,anonymous,finale?new Date():null,finale?1:null]);
      const id=Number(created.insertId),entries=[],weeks=[],matches=[];
      for(const user of [group.owner,group.member])await db.pool.execute('INSERT INTO bracket_members (bracket_id,group_id,user_id,bracket_role) VALUES (?,?,?,?)',[id,group.id,user.id,user.id===group.owner.id?'commissioner':'member']);
      for(let i=0;i<4;i++) {
        const [song]=await db.pool.execute('INSERT INTO songs (artist,title) VALUES (?,?)',['Test artist',`Song ${sequence}-${i}`]);
        const [entry]=await db.pool.execute('INSERT INTO bracket_songs (bracket_id,position,region_number,song_id,seed_number) VALUES (?,?,1,?,?)',[id,i+1,song.insertId,i+1]);entries.push(Number(entry.insertId));
      }
      for(let round=1;round<=2;round++) {
        const [r]=await db.pool.execute('INSERT INTO bracket_rounds (bracket_id,round_number,name) VALUES (?,?,?)',[id,round,round===1?'Final Four':'Championship']);
        const [week]=await db.pool.execute('INSERT INTO bracket_weeks (bracket_id,round_id,week_number,opens_at) VALUES (?,?,?,?)',[id,r.insertId,round,round===1?new Date(Date.now()-60000):null]);weeks.push(Number(week.insertId));
      }
      for(const [week,a,b] of [[weeks[0],entries[0],entries[1]],[weeks[0],entries[2],entries[3]],[weeks[1],entries[0],entries[2]]]) {
        const [m]=await db.pool.execute('INSERT INTO matchups (bracket_id,week_id,matchup_number,song_a_entry_id,song_b_entry_id,winner_entry_id) VALUES (?,?,?,?,?,?)',[id,week,matches.length+1,a,b,complete?a:null]);matches.push(Number(m.insertId));
      }
      await db.pool.execute("UPDATE matchups SET next_matchup_id=?,next_slot='A' WHERE matchup_id=?",[matches[2],matches[0]]);
      await db.pool.execute("UPDATE matchups SET next_matchup_id=?,next_slot='B' WHERE matchup_id=?",[matches[2],matches[1]]);
      if(finale)await db.pool.execute("INSERT INTO bracket_finale_sessions (bracket_id,started_by_user_id,start_round_number,status) VALUES (?,?,1,'active')",[id,group.owner.id]);
      return {id,entries,weeks,matches};
    }
    const a=groups[0],b=groups[1];
    const vote=(br,user,index=0,entry=br.entries[index*2])=>http(`/api/matchups/${br.matches[index]}/votes`,{cookie:user.cookie,method:'POST',body:{userId:user.id,selectedEntryId:entry,comment:'Test vote'}});

    await t.test('site feedback accepts submissions and limits review and deletion to supers in the same group',async()=>{
      const path='/api/site-feedback';
      const submit=(cookie,body)=>http(path,{cookie,method:'POST',body});
      const input={kind:'suggestion',message:'  Show the next voting deadline.  '};
      assert.equal((await submit(undefined,input)).status,401);
      assert.equal((await submit(a.member.cookie,{...input,message:'   '})).status,400);
      assert.equal((await submit(a.member.cookie,input)).status,201);
      assert.equal((await submit(b.member.cookie,{kind:'complaint',message:'A separate group submission'})).status,201);
      assert.equal((await http(path,{cookie:a.member.cookie})).status,403);
      const list=await http(path,{cookie:a.owner.cookie});
      assert.equal(list.status,200);
      assert.equal(list.body.feedback.length,1);
      const [entry]=list.body.feedback;
      assert.equal(entry.message,input.message.trim());
      assert.equal(entry.kind,input.kind);
      assert.ok(entry.authorName);
      const remove=cookie=>http(`${path}/${entry.feedbackId}`,{cookie,method:'DELETE'});
      assert.equal((await remove(a.member.cookie)).status,403);
      assert.equal((await remove(b.owner.cookie)).status,404);
      assert.equal((await remove(a.owner.cookie)).status,404);
      await submit(a.member.cookie,{kind:'complaint',message:'Another submission'});
      const all=(await http(path,{cookie:a.owner.cookie})).body.feedback;
      const newest=all[0].feedbackId;
      const bulk=(action,cookie,body)=>http(path+'/'+action,{cookie,method:'POST',body});
      assert.equal((await bulk('archive',a.member.cookie,{ids:[entry.feedbackId]})).status,403);
      assert.deepEqual((await bulk('archive',a.owner.cookie,{ids:[entry.feedbackId],through:newest})).body,{affected:1});
      assert.deepEqual((await bulk('delete',a.owner.cookie,{ids:[entry.feedbackId]})).body,{affected:0});
      const archived=(await http(path+'?archived=1',{cookie:a.owner.cookie})).body;
      assert.deepEqual(archived.feedback.map(item=>item.feedbackId),[newest]);
      assert.deepEqual((await bulk('archive',a.owner.cookie,{ids:[entry.feedbackId]})).body,{affected:1});
      assert.equal((await remove(b.owner.cookie)).status,404);
      assert.deepEqual((await bulk('delete',a.owner.cookie,{ids:[],through:newest,snapshotAt:archived.snapshotAt})).body,{affected:1});
      assert.equal((await remove(a.owner.cookie)).status,200);
      assert.deepEqual((await http(path,{cookie:a.owner.cookie})).body.feedback,[]);
      assert.equal((await http(path,{cookie:b.owner.cookie})).body.feedback.length,1);
    });

    await t.test('bracket chat is shared only by accepted participants in that bracket', async()=>{
      const source=await bracket(a);
      const other=await bracket(a,{complete:true});
      const path=`/api/brackets/${source.id}/chat`;
      const otherPath=`/api/brackets/${other.id}/chat`;
      const cookie=a.member.cookie;
      const post=(body,session=cookie,url=path)=>http(url,{cookie:session,method:'POST',body});
      const draft={clientMessageId:'12345678-1234-4123-8123-123456789012',body:'  <b>Hello bracket</b>  '};
      assert.equal((await http(path)).status,401);
      assert.equal((await post({...draft,body:'   '})).status,400);
      assert.equal((await post(draft,b.member.cookie)).status,404);
      assert.equal((await http(path,{cookie:b.owner.cookie})).status,404);
      const posted=await post(draft);
      assert.equal(posted.status,201,JSON.stringify(posted.body));
      assert.deepEqual((await post(draft)).body,posted.body);
      const own=await http(path,{cookie});
      assert.equal(own.body.messages.length,1);
      assert.equal(own.body.messages[0].body,'<b>Hello bracket</b>');
      assert.equal(own.body.messages[0].isOwn,true);
      const shared=await http(path,{cookie:a.owner.cookie});
      assert.deepEqual(shared.body.messages,[{...own.body.messages[0],isOwn:false}]);
      assert.deepEqual((await http(otherPath,{cookie})).body.messages,[]);
      assert.equal((await post(draft,cookie,otherPath)).status,201);
      assert.equal((await http(`/api/brackets/${source.id}/voting`,{cookie})).body.canChat,true);
      assert.equal((await http(`/api/brackets/${other.id}`,{cookie})).body.canChat,true);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[other.id,a.member.id]);
      assert.equal((await http(otherPath,{cookie})).status,404);
      assert.equal((await post(draft,cookie,otherPath)).status,404);
      await db.pool.execute('DELETE FROM bracket_members WHERE bracket_id=? AND user_id=?',[other.id,a.owner.id]);
      assert.equal((await http(otherPath,{cookie:a.owner.cookie})).status,404);
      assert.equal((await http(path+'?before=1&after=1',{cookie})).status,400);
      await db.pool.execute(
        `INSERT INTO bracket_chat_messages (bracket_id,user_id,client_message_id,body)
         VALUES ${Array.from({length:51},()=>"(?,?,UUID(),'History message')").join(',')}`,
        Array.from({length:51},()=>[source.id,a.owner.id]).flat());
      const latest=(await http(path,{cookie})).body;
      assert.equal(latest.messages.length,50);
      assert.equal(latest.hasMore,true);
      const older=(await http(path+'?before='+latest.messages[0].messageId,{cookie})).body;
      assert.equal(older.messages.length,2);
      assert.equal(older.messages[0].messageId,posted.body.messageId);
      assert.equal(older.hasMore,false);
      const updates=(await http(path+'?after='+posted.body.messageId,{cookie})).body;
      assert.equal(updates.messages.length,50);
      assert.equal(updates.hasMore,true);
      assert.ok(updates.messages.every((message,index)=>index===0 || message.messageId>updates.messages[index-1].messageId));
      assert.equal((await http(`/api/admin/brackets/${other.id}`,{cookie:a.owner.cookie,method:'DELETE'})).status,200);
      const [[row]]=await db.pool.execute('SELECT COUNT(*) AS count FROM bracket_chat_messages WHERE bracket_id=?',[other.id]);
      assert.equal(row.count,0);
    });

    await t.test('bracket chat tracks unread posts per participant and never rewinds a read marker',async()=>{
      const br=await bracket(a);
      const other=await bracket(a);
      const path=`/api/brackets/${br.id}/chat`;
      const unread=cookie=>http(path+'?unread=1',{cookie});
      const post=(url,clientMessageId)=>http(url,{cookie:a.member.cookie,method:'POST',body:{clientMessageId,body:'Chat message'}});
      const mark=(messageId,cookie=a.owner.cookie)=>http(path,{cookie,method:'PUT',body:{messageId}});
      const first=(await post(path,'12345678-1234-4123-8123-123456789001')).body.messageId;
      const second=(await post(path,'12345678-1234-4123-8123-123456789002')).body.messageId;
      assert.deepEqual((await unread(a.owner.cookie)).body,{lastReadMessageId:0,latestMessageId:second,unreadCount:2});
      assert.deepEqual((await unread(a.member.cookie)).body,{lastReadMessageId:0,latestMessageId:second,unreadCount:0});
      assert.equal((await unread(b.owner.cookie)).status,404);
      assert.deepEqual((await mark(first)).body,{lastReadMessageId:first,latestMessageId:second,unreadCount:1});
      assert.deepEqual((await mark(second)).body,{lastReadMessageId:second,latestMessageId:second,unreadCount:0});
      assert.deepEqual((await mark(first)).body,{lastReadMessageId:second,latestMessageId:second,unreadCount:0});
      const wrongBracket=(await post(`/api/brackets/${other.id}/chat`,'12345678-1234-4123-8123-123456789003')).body.messageId;
      assert.equal((await mark(wrongBracket)).status,404);
      assert.equal((await mark(second,b.owner.cookie)).status,404);
      const third=(await post(path,'12345678-1234-4123-8123-123456789004')).body.messageId;
      assert.deepEqual((await unread(a.owner.cookie)).body,{lastReadMessageId:second,latestMessageId:third,unreadCount:1});
    });

    await t.test('an open bracket chat stream signals unread updates immediately after a post',async()=>{
      const br=await bracket(a);
      const path=`/api/brackets/${br.id}/chat`;
      assert.equal((await http(path+'/events',{cookie:b.owner.cookie})).status,404);
      const response=await fetch(base+path+'/events',{
        headers:{Cookie:a.owner.cookie}, signal:AbortSignal.timeout(5000)
      });
      assert.equal(response.status,200);
      assert.match(response.headers.get('content-type'),/text\/event-stream/);
      const reader=response.body.getReader();
      let events='';
      const decoder=new TextDecoder();
      async function waitForEvent(text) {
        while (!events.includes(text)) {
          const {value,done}=await reader.read();
          assert.equal(done,false);
          events+=decoder.decode(value,{stream:true});
        }
      }
      try {
        await waitForEvent(': connected');
        const posted=await http(path,{cookie:a.member.cookie,method:'POST',
          body:{clientMessageId:'12345678-1234-4123-8123-123456789005',body:'Live unread badge'}});
        assert.equal(posted.status,201);
        await waitForEvent('event: chat-change');
        const state=await http(path+'?unread=1',{cookie:a.owner.cookie});
        assert.deepEqual(state.body,{lastReadMessageId:0,latestMessageId:posted.body.messageId,unreadCount:1});
      } finally {
        await reader.cancel();
      }
    });

    await t.test('sidebar history requires accepted participation in a completed bracket',async()=>{
      const br=await bracket(a);
      const eligible=async()=>{
        const response=await http('/api/my/brackets',{cookie:a.member.cookie});
        assert.equal(response.status,200);
        return response.body.hasBracketHistory;
      };
      assert.equal(await eligible(),false);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      await db.pool.execute("UPDATE brackets SET completed_at=NOW(6) WHERE bracket_id=?",[br.id]);
      assert.equal(await eligible(),false);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='accepted',non_finale_participant=FALSE,finale_participant=FALSE WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      assert.equal(await eligible(),false);
      await db.pool.execute('UPDATE bracket_members SET finale_participant=TRUE WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);
      assert.equal(await eligible(),true);
      await db.pool.execute('UPDATE brackets SET completed_at=NULL WHERE bracket_id=?',[br.id]);
      assert.equal(await eligible(),false);
    });

    await t.test('bracket history returns the assigned artist for both sides of a matchup',async()=>{
      const br=await bracket(a,{complete:true});
      const path=`/api/brackets/${br.id}`;
      const singleArtist=await http(path,{cookie:a.owner.cookie});
      assert.equal(singleArtist.status,200);
      assert.equal(singleArtist.body.hasMultipleArtists,false);

      await db.pool.execute('UPDATE songs s JOIN bracket_songs bs ON bs.song_id=s.song_id SET s.artist=? WHERE bs.bracket_song_id=?',['Cover artist',br.entries[1]]);
      const history=await http(path,{cookie:a.owner.cookie});
      assert.equal(history.status,200);
      assert.equal(history.body.hasMultipleArtists,true);
      const [firstMatch]=history.body.rounds[0].matchups;
      assert.equal(firstMatch.songA.artist,'Test artist');
      assert.equal(firstMatch.songB.artist,'Cover artist');
      const votingPage=await http(`${path}/voting`,{cookie:a.member.cookie});
      assert.equal(votingPage.status,200);
      assert.equal(Number(votingPage.body.bracket.hasMultipleArtists),1);
      const [liveMatch]=votingPage.body.weeks[0].matchups;
      assert.equal(liveMatch.songA.artist,'Test artist');
      assert.equal(liveMatch.songB.artist,'Cover artist');
    });

    await t.test('bracket album shades agree across viewers and stay private on unresolved slots',async()=>{
      const br=await bracket(a);
      const covers=['https://example.test/first.png','https://example.test/second.png'];
      const samples=[['#a02020','#123456'],['#a12020','#2233bb']];
      for (const [index, url] of covers.entries()) {
        await db.pool.execute('INSERT INTO album_cover_color_samples (cover_key,colors) VALUES (?,?)',
          [coverKey(url),JSON.stringify(samples[index])]);
      }
      for (const [index, entry] of br.entries.entries()) {
        const album=index<2?0:1;
        await db.pool.execute('UPDATE songs s JOIN bracket_songs bs ON bs.song_id=s.song_id SET s.album=?,s.album_cover_url=? WHERE bs.bracket_song_id=?',
          [album===0?'First album':'Second album',covers[album],entry]);
      }
      const path=`/api/brackets/${br.id}`;
      const views=await Promise.all([a.owner,a.member].map(user=>http(`${path}/voting`,{cookie:user.cookie})));
      assert.ok(views.every(view=>view.status===200));
      const shade=match=>[match.songA.boxColor,match.songB.boxColor];
      const [first,second]=views[1].body.weeks[0].matchups;
      assert.deepEqual(views[0].body.weeks[0].matchups.map(shade),[shade(first),shade(second)]);
      assert.equal(first.songA.boxColor,'#a02020');
      assert.equal(first.songA.boxColor,first.songB.boxColor);
      assert.equal(second.songA.boxColor,second.songB.boxColor);
      assert.equal(second.songA.boxColor,'#2233bb');
      assert.deepEqual(shade(views[1].body.weeks[1].matchups[0]),[null,null]);
      const history=await http(path,{cookie:a.owner.cookie});
      assert.deepEqual(history.body.rounds[0].matchups.map(shade),[shade(first),shade(second)]);
    });

    await t.test('unavailable private cover URLs are cached temporarily',async()=>{
      const url='http://127.0.0.1/cover.png';
      const views=await Promise.all([loadCoverColors(db.pool,[url]),loadCoverColors(db.pool,[url])]);
      assert.ok(views.every(view=>view.has(url)));
      assert.deepEqual(views.map(view=>view.get(url)),[[],[]]);
      const [[row]]=await db.pool.execute(
        'SELECT expires_at > NOW(6) AS retryLater FROM album_cover_color_samples WHERE cover_key=?',[coverKey(url)]);
      assert.equal(row.retryLater,1);
    });

    await t.test('speed advances the faster side of an online tie using session opening time',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE brackets SET tiebreaker_option='speed' WHERE bracket_id=?",[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=DATE_SUB(NOW(6),INTERVAL 10 MINUTE),closes_at=DATE_SUB(NOW(6),INTERVAL 1 MINUTE) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute(`INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at)
        VALUES (?,?,?,?,DATE_SUB(NOW(6),INTERVAL 2 MINUTE)),(?,?,?,?,DATE_SUB(NOW(6),INTERVAL 5 MINUTE))`,
        [br.id,br.matches[0],a.owner.id,br.entries[0],br.id,br.matches[0],a.member.id,br.entries[1]]);
      const connection=await db.pool.getConnection();
      try {
        await connection.beginTransaction();
        await finalizeClosedMatchups(connection,br.id,br.weeks[0]);
        await connection.commit();
      } finally {connection.release();}
      const [[match]]=await db.pool.execute('SELECT winner_entry_id,decided_tiebreaker,random_tiebreaker_vote_entry_id FROM matchups WHERE matchup_id=?',[br.matches[0]]);
      assert.equal(Number(match.winner_entry_id),br.entries[1]);
      assert.equal(match.decided_tiebreaker,'speed');
      assert.equal(match.random_tiebreaker_vote_entry_id,null);
      const path=`/api/admin/brackets/${br.id}/matchups/${br.matches[0]}/ballots`;
      const loaded=await http(path,{cookie:a.owner.cookie});
      assert.equal(loaded.status,200);
      const correction=await http(path,{cookie:a.owner.cookie,method:'PUT',body:{
        revision:loaded.body.revision,ballots:[{userId:a.member.id,selectedEntryId:br.entries[1]}]
      }});
      assert.equal(correction.status,200,JSON.stringify(correction.body));
      assert.equal(correction.body.winnerEntryId,br.entries[0]);
      const [[recorded]]=await db.pool.execute(`SELECT admin_recorded,submitted_at>DATE_SUB(NOW(6),INTERVAL 30 SECOND) AS justSubmitted
        FROM votes WHERE matchup_id=? AND user_id=?`,[br.matches[0],a.member.id]);
      assert.equal(recorded.admin_recorded,1);
      assert.equal(recorded.justSubmitted,1);
    });

    await t.test('commissioners can set and disclose tiebreakers for open and future matchups',async()=>{
      const br=await bracket(a);
      const path=id=>`/api/admin/brackets/${br.id}/matchups/${id}/ballots`;
      const cookie=a.owner.cookie;
      const save=async (id,tieBreakEntryId)=>{
        const loaded=await http(path(id),{cookie});
        assert.equal(loaded.status,200);
        const result=await http(path(id),{cookie,method:'PUT',body:{revision:loaded.body.revision,ballots:[],tieBreakEntryId}});
        assert.equal(result.status,200,JSON.stringify(result.body));
        assert.equal(result.body.winnerEntryId,null);
      };
      const [openId,,futureId]=br.matches;
      const future=await http(path(futureId),{cookie});
      assert.equal(future.body.canEdit,false);
      assert.equal(future.body.canSetTieBreak,true);
      assert.equal(future.body.canPickTieSong,false);
      const invalid=await http(path(futureId),{cookie,method:'PUT',body:{revision:future.body.revision,ballots:[],tieBreakEntryId:br.entries[0]}});
      assert.equal(invalid.status,400);
      await save(futureId,'speed');
      assert.equal((await http(path(futureId),{cookie})).body.tieBreakSelection,'speed');
      await save(openId,br.entries[1]);
      const visible=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});
      const matches=visible.body.weeks.flatMap(week=>week.matchups);
      assert.match(matches.find(match=>match.matchupId===openId).tieOverrideExplanation,/commissioner selected “Song/);
      assert.match(matches.find(match=>match.matchupId===futureId).tieOverrideExplanation,/commissioner selected Speed/);
      assert.equal((await vote(br,a.owner,0,br.entries[0])).status,200);
      assert.equal((await vote(br,a.member,0,br.entries[1])).status,200);
      const advanced=await http(`/api/admin/brackets/${br.id}/advance-week`,{cookie,method:'POST',body:{weekId:br.weeks[0],nextClosesAt:null}});
      assert.equal(advanced.status,200,JSON.stringify(advanced.body));
      const [[result]]=await db.pool.execute('SELECT winner_entry_id,decided_tiebreaker FROM matchups WHERE matchup_id=?',[openId]);
      assert.equal(Number(result.winner_entry_id),br.entries[1]);
      assert.equal(result.decided_tiebreaker,'admin_pick');
    });

    await t.test('custom bracket email is scoped to managers and accepted participants',async()=>{
      const group=groups[0], other=groups[1], br=await bracket(group);
      const path=`/api/admin/brackets/${br.id}/email`;
      const body={subject:'Bracket news',body:'Hello\nEveryone',requestId:'12345678-1234-1234-1234-123456789abc'};
      assert.notEqual((await http(path,{method:'POST',cookie:group.member.cookie,body})).status,200);
      assert.notEqual((await http(path,{method:'POST',cookie:other.owner.cookie,body})).status,200);
      assert.equal(customEmails.length,0);
      await db.pool.execute('UPDATE bracket_members SET non_finale_participant=FALSE,finale_participant=FALSE WHERE bracket_id=? AND user_id=?',[br.id,group.owner.id]);
      const allRoles=await http(path,{method:'POST',cookie:group.owner.cookie,body});
      assert.equal(allRoles.status,200);assert.deepEqual(allRoles.body,{sent:2,failed:0});
      assert.deepEqual(customEmails.map(message=>message.to).sort(),[group.owner.email,group.member.email].sort());
      customEmails.length=0;
      const selected=await http(path,{method:'POST',cookie:group.owner.cookie,body:{...body,recipientIds:[group.member.id]}});
      assert.equal(selected.status,200);assert.equal(selected.body.sent,1);
      assert.deepEqual(customEmails.map(message=>message.to),[group.member.email]);
      assert.equal((await http(path,{method:'POST',cookie:group.owner.cookie,body:{...body,recipientIds:[]}})).status,400);
      assert.equal((await http(path,{method:'POST',cookie:group.owner.cookie,body:{...body,recipientIds:[other.member.id]}})).status,409);
      assert.equal(customEmails.length,1);
      customEmails.length=0;
      await db.pool.execute("UPDATE bracket_members SET invitation_status='declined' WHERE bracket_id=? AND user_id=?",[br.id,group.member.id]);
      assert.equal((await http(path,{method:'POST',cookie:group.owner.cookie,body:{...body,recipientIds:[group.member.id]}})).status,409);
      const sent=await http(path,{method:'POST',cookie:group.owner.cookie,body});
      assert.equal(sent.status,200);assert.deepEqual(sent.body,{sent:1,failed:0});
      assert.equal(customEmails[0].to,group.owner.email);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='accepted',bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,group.member.id]);
      const commissioner=await http(path,{method:'POST',cookie:group.member.cookie,body});
      assert.equal(commissioner.status,200);assert.equal(commissioner.body.sent,2);
      assert.deepEqual(customEmails.slice(-2).map(message=>message.to).sort(),[group.owner.email,group.member.email].sort());
      assert.equal((await http(path,{method:'POST',cookie:group.owner.cookie,body:{...body,subject:''}})).status,400);
      await db.pool.execute("UPDATE bracket_members SET bracket_role='member' WHERE bracket_id=?",[br.id]);
    });
    await t.test('commissioner permissions are scoped, accepted, and revocable; roles remain super-managed',async()=>{
      const br=await bracket(a),other=await bracket(a),foreign=await bracket(b);
      const path=`/api/admin/brackets/${br.id}`;
      const members=[a.owner.id,a.member.id];
      const assign=(role)=>http(`${path}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:members,participantRoles:{[a.member.id]:role}}});
      assert.equal((await assign('commissioner')).status,200);
      assert.equal((await http(path,{cookie:a.member.cookie})).body.bracket.participantRoles[a.member.id],'commissioner');
      // Match both browser Pause buttons: POST with no JSON body.
      assert.equal((await http(`${path}/pause`,{cookie:a.member.cookie,method:'POST'})).status,200);
      const [[paused]]=await db.pool.execute('SELECT paused_at FROM brackets WHERE bracket_id=?',[br.id]);
      assert.ok(paused.paused_at);
      assert.equal((await http(`${path}/pause`,{cookie:a.member.cookie,method:'POST'})).status,200);
      assert.equal((await http(`${path}/resume`,{cookie:a.member.cookie,method:'POST',body:{}})).status,200);
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).body.canManage,true);
      const list=await http('/api/admin/brackets',{cookie:a.member.cookie});
      assert.deepEqual(list.body.brackets.map(row=>row.bracketId),[br.id]);
      for(const id of [other.id,foreign.id])assert.equal((await http(`/api/admin/brackets/${id}`,{cookie:a.member.cookie})).status,404);
      assert.equal((await http('/api/users',{cookie:a.member.cookie})).status,403);
      assert.equal((await http('/api/admin/brackets',{cookie:a.member.cookie,method:'POST',body:{}})).status,403);
      assert.equal((await http(`${path}/participants`,{cookie:a.member.cookie,method:'PUT',body:{participantIds:members,participantRoles:{[a.owner.id]:'member'}}})).status,403);
      assert.equal((await assign('super')).status,400);
      // Shared songs are isolated when a commissioner edits only their bracket.
      const [[source]]=await db.pool.execute('SELECT song_id FROM bracket_songs WHERE bracket_song_id=?',[br.entries[0]]);
      await db.pool.execute('UPDATE bracket_songs SET song_id=? WHERE bracket_song_id=?',[source.song_id,other.entries[0]]);
      const detail=(await http(path,{cookie:a.member.cookie})).body.bracket;
      await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[0],a.member.id,br.entries[0]]);
      const structure=async()=>{
        const snapshots=[];
        for(const table of ['brackets','matchups','votes','bracket_weeks','bracket_rounds']) snapshots.push((await db.pool.execute(`SELECT * FROM ${table} WHERE bracket_id=?`,[br.id]))[0]);
        snapshots.push((await db.pool.execute('SELECT bracket_song_id,position,seed_number,assigned_seed FROM bracket_songs WHERE bracket_id=? ORDER BY position',[br.id]))[0]);
        return snapshots;
      };
      const before=await structure();
      const medleyTracks=['Opening track','Closing track'];
      const body={metadataOnly:true,resetHistory:true,songs:detail.songs.map((song,i)=>({
        ...song,seed:16,assignedSeed:16,title:i===0?'Commissioner edit':song.title,
        youtubeUrl:'https://youtube.com/watch?v=test',...(i===0?{medleyTracks}:{})
      }))};
      const edited=await http(`${path}/songs`,{cookie:a.member.cookie,method:'PUT',body});
      assert.deepEqual(await structure(),before,'metadata edits preserve the entire tournament and ballots');
      assert.equal((await http(`${path}/songs`,{cookie:a.member.cookie,method:'PUT',body:{...body,songs:[...body.songs].reverse()}})).status,409);
      assert.deepEqual(await structure(),before,'stale order cannot reset a tournament');
      assert.equal(edited.status,200,JSON.stringify(edited.body));
      assert.deepEqual((await http(path,{cookie:a.member.cookie})).body.bracket.songs[0].medleyTracks,medleyTracks);
      const [[original]]=await db.pool.execute('SELECT title FROM songs WHERE song_id=?',[source.song_id]);
      assert.notEqual(original.title,'Commissioner edit');
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      assert.equal((await http(path,{cookie:a.member.cookie})).status,404);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='accepted' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      assert.equal((await assign('member')).status,200);
      assert.equal((await http(path,{cookie:a.member.cookie})).status,404);
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).body.canManage,false);
      assert.equal((await vote(br,a.member)).status,200);
    });

    await t.test('reseeding with decided matchups requires a fresh Session 1 start',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}`,cookie=a.owner.cookie;
      await db.pool.execute('UPDATE matchups SET winner_entry_id=? WHERE matchup_id=?',[br.entries[0],br.matches[0]]);
      await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[0],a.owner.id,br.entries[0]]);
      const {bracket:detail}=(await http(path,{cookie})).body;
      const body={...detail,anonymous:!!detail.anonymous,songCount:4,songsPerSession:2,sessionDurationMinutes:60,seedingSize:4,
        songs:detail.songs.map((song,i)=>({...song,assignedSeed:i+1}))};
      for(const resetHistory of [false,true]) {
        const blocked=await http(path,{cookie,method:'PUT',body:{...body,resetHistory}});
        assert.equal(blocked.status,409,JSON.stringify(blocked.body));
        assert.equal(blocked.body.requiresNewStart,true);
      }
      const [[oldVote]]=await db.pool.execute('SELECT selected_entry_id FROM votes WHERE bracket_id=?',[br.id]);
      assert.equal(Number(oldVote.selected_entry_id),br.entries[0]);

      const start=new Date(Math.ceil(Date.now()/1000)*1000+3600000);
      const saved=await http(path,{cookie,method:'PUT',body:{...body,resetHistory:true,startAt:start.toISOString()}});
      assert.equal(saved.status,200,JSON.stringify(saved.body));
      const [weeks]=await db.pool.execute('SELECT week_number,opens_at,closes_at FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]);
      assert.deepEqual(weeks.map(row=>row.week_number),[1,2]);
      assert.deepEqual(weeks.map(row=>new Date(row.opens_at).getTime()),[start.getTime(),start.getTime()+3600000]);
      assert.deepEqual(weeks.map(row=>new Date(row.closes_at).getTime()),[start.getTime()+3600000,start.getTime()+7200000]);
      const [votes]=await db.pool.execute('SELECT selected_entry_id FROM votes WHERE bracket_id=?',[br.id]);
      const [winners]=await db.pool.execute('SELECT winner_entry_id FROM matchups WHERE bracket_id=? AND winner_entry_id IS NOT NULL',[br.id]);
      assert.deepEqual(votes,[]);
      assert.deepEqual(winners,[]);
    });

    await t.test('participant saves require a commissioner and concurrent changes cannot remove the last one',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/participants`;
      const save=body=>http(path,{cookie:a.owner.cookie,method:'PUT',body});
      assert.equal((await save({participantIds:[]})).status,400);
      assert.equal((await save({participantIds:[a.member.id]})).status,400,'omitting roles must not bypass commissioner requirement');
      assert.equal((await save({participantIds:[a.owner.id,a.member.id],participantRoles:{[a.owner.id]:'member'}})).status,400);
      let [[roster]]=await db.pool.execute("SELECT COUNT(*) AS total FROM bracket_members WHERE bracket_id=? AND bracket_role='commissioner'",[br.id]);
      assert.equal(Number(roster.total),1,'failed updates roll back membership removal');
      assert.equal((await save({participantIds:[a.owner.id,a.member.id],participantRoles:{[a.member.id]:'commissioner'}})).status,200);
      const results=await Promise.all([
        save({participantIds:[a.owner.id,a.member.id],participantRoles:{[a.owner.id]:'member'}}),
        save({participantIds:[a.owner.id,a.member.id],participantRoles:{[a.member.id]:'member'}})
      ]);
      assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
      [[roster]]=await db.pool.execute("SELECT COUNT(*) AS total FROM bracket_members WHERE bracket_id=? AND bracket_role='commissioner'",[br.id]);
      assert.equal(Number(roster.total),1);
      const invalidDraft=await http('/api/admin/brackets/draft',{cookie:a.owner.cookie,method:'POST',body:{title:'No commissioner',artist:'Test',participantIds:[a.owner.id],participantRoles:{[a.owner.id]:'member'}}});
      assert.equal(invalidDraft.status,400);
    });

    await t.test('accepting a commissioner invitation never opens voting before the scheduled start',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE brackets SET start_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=?",[br.id]);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const [[before]]=await db.pool.execute('SELECT start_at FROM brackets WHERE bracket_id=?',[br.id]);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie,method:'POST',body:{response:'accepted'}})).status,200);
      const [[after]]=await db.pool.execute('SELECT start_at FROM brackets WHERE bracket_id=?',[br.id]);
      assert.equal(after.start_at.getTime(),before.start_at.getTime());
      const navigation=await http('/api/my/brackets',{cookie:a.member.cookie});
      const link=navigation.body.brackets.find(row=>row.bracketId===br.id);
      assert.ok(link);assert.equal(link.navigationStatus,'upcoming');assert.equal(link.invitationStatus,'accepted');
      await db.pool.execute("UPDATE bracket_weeks SET opens_at=DATE_SUB(NOW(),INTERVAL 2 MINUTE),closes_at=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE week_id=?",[br.weeks[0]]);
      const view=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});
      assert.equal(view.status,200);assert.equal(view.body.isUpcoming,true);assert.deepEqual(view.body.weeks,[]);
      const [[results]]=await db.pool.execute('SELECT COUNT(*) AS total FROM matchups WHERE bracket_id=? AND winner_entry_id IS NOT NULL',[br.id]);assert.equal(Number(results.total),0);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NULL WHERE week_id=?',[br.weeks[0]]);
      const ballotPath=`/api/admin/brackets/${br.id}/matchups/${br.matches[0]}/ballots`;
      const editor=await http(ballotPath,{cookie:a.member.cookie});
      assert.equal(editor.status,200);assert.equal(editor.body.canEdit,false);
      assert.equal((await http(ballotPath,{cookie:a.member.cookie,method:'PUT',body:{revision:editor.body.revision,ballots:[{userId:a.member.id,selectedEntryId:br.entries[0]}]}})).status,409);
      assert.equal((await http(`/api/admin/brackets/${br.id}/advance-week`,{cookie:a.member.cookie})).status,409);
      assert.equal((await http(`/api/brackets/${br.id}/finale`,{cookie:a.member.cookie,method:'POST',body:{startRoundNumber:1,participantIds:[a.member.id]}})).status,409);
      // Even stale session timestamps in the past must not bypass the bracket start.
      assert.equal((await vote(br,a.member)).status,409);
      const [[count]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE bracket_id=?',[br.id]);assert.equal(Number(count.total),0);
      await db.pool.execute("UPDATE brackets SET start_at=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE bracket_id=?",[br.id]);
      await db.pool.execute("UPDATE bracket_weeks SET opens_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE week_id=?",[br.weeks[0]]);
      assert.equal((await vote(br,a.member)).status,409);
      await db.pool.execute("UPDATE bracket_weeks SET opens_at=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE week_id=?",[br.weeks[0]]);
      assert.equal((await vote(br,a.member)).status,200);
      const startedNavigation=await http('/api/my/brackets',{cookie:a.member.cookie});
      assert.equal(startedNavigation.body.brackets.find(row=>row.bracketId===br.id).navigationStatus,'active');
    });

    await t.test('completed brackets stay out of sidebar navigation even with a pending invitation', async () => {
      const br = await bracket(a);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?", [br.id, a.member.id]);
      const links = async () => {
        const response = await http('/api/my/brackets', {cookie: a.member.cookie});
        assert.equal(response.status, 200);
        return response.body.brackets;
      };
      assert.ok((await links()).some(row => row.bracketId === br.id));
      await db.pool.execute("UPDATE brackets SET status='complete' WHERE bracket_id=?", [br.id]);
      assert.ok(!(await links()).some(row => row.bracketId === br.id));
      await db.pool.execute("UPDATE brackets SET status='active',completed_at=NOW(6) WHERE bracket_id=?", [br.id]);
      assert.ok(!(await links()).some(row => row.bracketId === br.id));
    });

    await t.test('invitations gate all bracket details until acceptance and removal revokes access',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const invite=await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie});
      assert.equal(invite.status,200);assert.equal(invite.body.canAccess,false);
      assert.deepEqual(Object.keys(invite.body).sort(),['bracketId','title','artist','startAt','invitationStatus','canAccess'].sort());
      for(const suffix of ['', '/voting','/finale-options'])assert.equal((await http(`/api/brackets/${br.id}${suffix}`,{cookie:a.member.cookie})).status,404);
      assert.equal((await vote(br,a.member)).status,404);
      const history=await http('/api/brackets',{cookie:a.member.cookie});
      assert.ok(!history.body.brackets.some(row=>row.bracketId===br.id));
      const navigation=await http('/api/my/brackets',{cookie:a.member.cookie});
      assert.equal(navigation.body.brackets.find(row=>row.bracketId===br.id).invitationStatus,'pending');
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:b.member.cookie})).status,404);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:b.member.cookie,method:'POST',body:{response:'accepted'}})).status,404);
      assert.equal((await http(`/api/admin/brackets/${br.id}/invitations`,{cookie:a.member.cookie})).status,404);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie,method:'POST',body:{response:'accepted',userId:a.owner.id}})).status,200);
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,200);
      assert.equal((await vote(br,a.member)).status,200);
      const removed=await http(`/api/admin/brackets/${br.id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id]}});
      assert.equal(removed.status,200);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie})).status,404);
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,404);
      assert.equal((await vote(br,a.member)).status,404);
      const [[votes]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);assert.equal(Number(votes.total),1);
      assert.equal((await http(`/api/admin/brackets/${br.id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id,a.member.id]}})).status,200);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie})).body.invitationStatus,'pending');
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,404);
    });

    await t.test('declined users can rejoin their invitation without bypassing timing or membership removal',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      for(let i=0;i<2;i++)assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie,method:'POST',body:{response:'declined'}})).status,200);

      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,404);
      assert.ok(!(await http('/api/my/brackets',{cookie:a.member.cookie})).body.brackets.some(row=>row.bracketId===br.id));
      assert.equal((await http(`/api/admin/brackets/${br.id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[]}})).status,400);
      const [[count]]=await db.pool.execute('SELECT COUNT(*) AS total FROM bracket_members WHERE bracket_id=?',[br.id]);assert.equal(Number(count.total),2);
      await db.pool.execute('UPDATE brackets SET start_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=?',[br.id]);
      const invitation=`/api/brackets/${br.id}/invitation`;
      assert.equal((await http(invitation,{cookie:b.member.cookie,method:'POST',body:{response:'accepted'}})).status,404);
      for(let i=0;i<2;i++)assert.equal((await http(invitation,{cookie:a.member.cookie,method:'POST',body:{response:'accepted'}})).status,200);
      const joined=await http(invitation,{cookie:a.member.cookie});
      assert.equal(joined.body.invitationStatus,'accepted');assert.equal(joined.body.canAccess,true);
      const upcoming=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});
      assert.equal(upcoming.status,200);assert.equal(upcoming.body.isUpcoming,true);assert.deepEqual(upcoming.body.weeks,[]);
      assert.notEqual((await vote(br,a.member)).status,200);
      assert.ok((await http('/api/my/brackets',{cookie:a.member.cookie})).body.brackets.some(row=>row.bracketId===br.id));
      assert.equal((await http(`/api/admin/brackets/${br.id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id]}})).status,200);
      assert.equal((await http(invitation,{cookie:a.member.cookie,method:'POST',body:{response:'accepted'}})).status,404);

    });

    await t.test('declined invitations stay in upcoming navigation after login until the start time',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE brackets SET start_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=?",[br.id]);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='declined' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const login=await http('/api/auth/login',{method:'POST',body:{username:a.member.email,password}});
      assert.equal(login.status,200);
      const links=()=>http('/api/my/brackets',{cookie:login.cookie});
      const upcoming=(await links()).body.brackets.find(row=>row.bracketId===br.id);
      assert.equal(upcoming.navigationStatus,'upcoming');assert.equal(upcoming.invitationStatus,'declined');assert.equal(upcoming.logoUrl,null);
      const invitation=await http(`/api/brackets/${br.id}/invitation`,{cookie:login.cookie});
      assert.equal(invitation.status,200);assert.equal(invitation.body.canAccess,false);
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:login.cookie})).status,404);
      assert.equal((await vote(br,a.member)).status,404);
      await db.pool.execute('UPDATE brackets SET start_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE bracket_id=?',[br.id]);
      assert.ok(!(await links()).body.brackets.some(row=>row.bracketId===br.id));
      await db.pool.execute('UPDATE brackets SET start_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=?',[br.id]);
      await db.pool.execute("UPDATE brackets SET status='draft' WHERE bracket_id=?",[br.id]);
      assert.ok(!(await links()).body.brackets.some(row=>row.bracketId===br.id));
      await db.pool.execute("UPDATE brackets SET status='complete',completed_at=NOW() WHERE bracket_id=?",[br.id]);
      assert.ok(!(await links()).body.brackets.some(row=>row.bracketId===br.id));
      await db.pool.execute("UPDATE brackets SET status='active',completed_at=NULL WHERE bracket_id=?",[br.id]);
      await db.pool.execute('DELETE FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);
      assert.ok(!(await links()).body.brackets.some(row=>row.bracketId===br.id));
    });

    await t.test('publishing creates pending invitations; email retry and concurrent response preserve consent',async()=>{
      const created=await http('/api/admin/brackets',{cookie:a.owner.cookie,method:'POST',body:{title:'Invitation test',artist:'Hidden songs',songCount:4,songList:'Secret A\nSecret B\nSecret C\nSecret D',participantIds:[a.owner.id,a.member.id],participantRoles:{[a.owner.id]:'commissioner'},startAt:'2027-06-01T18:00:00Z',songsPerSession:2,sessionDurationMinutes:null,tiebreakerOption:'random'}});
      assert.equal(created.status,201,JSON.stringify(created.body));
      const id=created.body.bracketId;
      const [members]=await db.pool.execute('SELECT invitation_status FROM bracket_members WHERE bracket_id=?',[id]);
      assert.ok(members.every(row=>row.invitation_status==='pending'));
      const env={APP_URL:'https://thesongshowdown.com',RESEND_API_KEY:'test',EMAIL_FROM:'sender@example.com'};
      const delivered=[];
      const first=await sendBracketInvitations(db.pool,id,{env,deliver:async message=>{if(message.to===a.member.email)throw Error('Temporary provider failure');delivered.push(message.to);}});
      assert.deepEqual(first,{sent:1,failed:1});
      await db.pool.execute("UPDATE bracket_members SET invitation_attempt_at=DATE_SUB(NOW(),INTERVAL 2 MINUTE) WHERE bracket_id=? AND invitation_delivery='failed'",[id]);
      const retry=await sendBracketInvitations(db.pool,id,{env,deliver:async message=>{delivered.push(message.to);}});
      assert.deepEqual(retry,{sent:1,failed:0});
      assert.deepEqual(await sendBracketInvitations(db.pool,id,{env,deliver:async()=>assert.fail('must not resend')}),{sent:0,failed:0});
      assert.equal(delivered.length,2);
      const responses=await Promise.all(['accepted','declined'].map(response=>http(`/api/brackets/${id}/invitation`,{cookie:a.member.cookie,method:'POST',body:{response}})));
      assert.deepEqual(responses.map(row=>row.status).sort(),[200,409]);
      const status=(await http(`/api/brackets/${id}/invitation`,{cookie:a.member.cookie})).body.invitationStatus;
      assert.ok(['accepted','declined'].includes(status));
      assert.equal((await http(`/api/admin/brackets/${id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id,a.member.id]}})).status,200);
      assert.equal((await http(`/api/brackets/${id}/invitation`,{cookie:a.member.cookie})).body.invitationStatus,status);
    });

    await t.test('HTTP authorization blocks unrelated owners and members on history, voting, finale reads/writes',async()=>{
      const foreign=await bracket(b,{complete:true});
      assert.equal((await http(`/api/brackets/${foreign.id}`)).status,401);
      for(const user of [a.owner,a.member])for(const suffix of ['', '/voting','/finale-options']) {
        const result=await http(`/api/brackets/${foreign.id}${suffix}`,{cookie:user.cookie});assert.equal(result.status,404);assert.equal(result.body.bracket,undefined);assert.equal(result.body.participants,undefined);
      }
      for(const user of [a.owner,a.member])for(const suffix of ['/finale','/finale/votes','/finale/participants','/finale/exit','/finale/resume']) {
        assert.equal((await http(`/api/brackets/${foreign.id}${suffix}`,{cookie:user.cookie,method:'POST',body:{}})).status,404);
      }
      assert.equal((await http(`/api/admin/brackets/${foreign.id}`,{cookie:a.owner.cookie})).status,404);
      assert.equal((await vote(foreign,a.owner)).status,404);
      assert.equal((await vote(foreign,a.member)).status,404);
      assert.equal((await http(`/api/brackets/${foreign.id}`,{cookie:b.member.cookie})).status,200);
      assert.equal((await http(`/api/admin/brackets/${foreign.id}`,{cookie:b.member.cookie})).status,404);
    });
    await t.test('login → vote → refreshed API data preserves selection; edits replace rather than duplicate votes',async()=>{
      const br=await bracket(a);
      assert.equal((await vote(br,a.member)).status,200);
      const result=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});assert.equal(result.status,200);
      assert.equal(result.body.weeks[0].matchups[0].selectedEntryId,br.entries[0]);
      assert.equal((await vote(br,a.member,0,br.entries[1])).status,200);
      const refreshed=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});assert.equal(refreshed.body.weeks[0].matchups[0].selectedEntryId,br.entries[1]);
      const [[count]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE matchup_id=? AND user_id=?',[br.matches[0],a.member.id]);assert.equal(Number(count.total),1);
      assert.equal((await vote(br,a.member,0,br.entries[2])).status,400);
      assert.equal((await http(`/api/matchups/${br.matches[0]}/votes`,{cookie:a.member.cookie,method:'POST',body:{userId:a.owner.id,selectedEntryId:br.entries[0]}})).status,403);
    });
    await t.test('anonymous HTTP views retain own vote but hide other participant identities',async()=>{
      const br=await bracket(a,{anonymous:true});
      assert.equal((await vote(br,a.member)).status,200);assert.equal((await vote(br,a.owner)).status,200);
      await db.pool.execute('UPDATE votes SET comment=? WHERE matchup_id=? AND user_id=?',['Owner’s private reason',br.matches[0],a.owner.id]);
      const open=await http(`/api/brackets/${br.id}/voting`,{cookie:a.owner.cookie});
      assert.deepEqual(open.body.weeks[0].matchups[0].ballots,[]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NOW(6) WHERE week_id=?',[br.weeks[0]]);
      const result=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});assert.equal(result.status,200);
      const match=result.body.weeks[0].matchups[0];assert.equal(match.selectedEntryId,br.entries[0]);assert.deepEqual(match.ballots,[]);assert.equal(match.voteCountA,2);
      const admin=await http(`/api/brackets/${br.id}/voting`,{cookie:a.owner.cookie});assert.equal(admin.body.weeks[0].matchups[0].ballots.length,2);
      assert.equal(match.comment,'Test vote');
      assert.equal(JSON.stringify(match).includes('Owner’s private reason'),false);
      assert.ok(admin.body.weeks[0].matchups[0].ballots.some(ballot=>ballot.comment==='Owner’s private reason'));

      await db.pool.execute("UPDATE brackets SET status='complete',completed_at=NOW(6) WHERE bracket_id=?",[br.id]);
      const historyPath=`/api/brackets/${br.id}`;
      const history=await http(historyPath,{cookie:a.member.cookie});
      assert.equal(history.status,200);
      assert.equal(history.body.rounds[0].matchups[0].comment,'Test vote');
      assert.deepEqual(history.body.rounds[0].matchups[0].ballots,[]);
      assert.equal(JSON.stringify(history.body).includes('Owner’s private reason'),false);

      await db.pool.execute('UPDATE brackets SET anonymous=FALSE WHERE bracket_id=?',[br.id]);
      const publicHistory=await http(historyPath,{cookie:a.member.cookie});
      assert.ok(publicHistory.body.rounds[0].matchups[0].ballots.some(ballot=>ballot.comment==='Owner’s private reason'));
      const publicVoting=await http(`${historyPath}/voting`,{cookie:a.member.cookie});
      assert.ok(publicVoting.body.weeks[0].matchups[0].ballots.some(ballot=>ballot.comment==='Owner’s private reason'));
    });
    await t.test('HTTP setup rejects email-only claims, expired tokens and token replay; logout revokes its session',async()=>{
      const email='initial@integration.example';
      const [created]=await db.pool.execute("INSERT INTO users (group_id,email,display_name,user_role) VALUES (?,?,?,'viewer')",[a.id,email,'Initial user']);
      assert.equal((await http('/api/auth/setup-password',{method:'POST',body:{username:email,password}})).status,400);
      const token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
      await db.pool.execute('INSERT INTO password_reset_tokens (token_hash,user_id,expires_at) VALUES (?,?,DATE_SUB(NOW(),INTERVAL 1 MINUTE))',[hash,created.insertId]);
      assert.equal((await http('/api/auth/setup-password',{method:'POST',body:{token,password}})).status,400);
      await db.pool.execute('UPDATE password_reset_tokens SET expires_at=DATE_ADD(NOW(),INTERVAL 30 MINUTE) WHERE token_hash=?',[hash]);
      assert.equal((await http('/api/auth/setup-password',{method:'POST',body:{token,password}})).status,200);
      assert.equal((await http('/api/auth/reset-password',{method:'POST',body:{token,password:'Replay password 123'}})).status,400);
      const [[row]]=await db.pool.execute('SELECT password_hash FROM users WHERE user_id=?',[created.insertId]);assert.ok(await verifyPassword(password,row.password_hash));
      const login=await http('/api/auth/login',{method:'POST',body:{username:email,password}});assert.equal(login.status,200);
      assert.equal((await http('/api/auth/logout',{cookie:login.cookie,method:'POST',body:{}})).status,200);
      assert.equal((await http('/api/auth/session',{cookie:login.cookie})).body.authenticated,false);
    });
    await t.test('MySQL constraints reject foreign-usership and a song outside the matchup',async()=>{
      const br=await bracket(a);
      await assert.rejects(db.pool.execute('INSERT INTO bracket_members (bracket_id,group_id,user_id) VALUES (?,?,?)',[br.id,a.id,b.member.id]),{code:'ER_NO_REFERENCED_ROW_2'});
      await assert.rejects(db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[0],a.member.id,br.entries[2]]),error=>error.sqlState==='45000');
      await assert.rejects(db.pool.execute('UPDATE matchups SET winner_entry_id=? WHERE matchup_id=?',[br.entries[2],br.matches[0]]),{code:'ER_CHECK_CONSTRAINT_VIOLATED'});
    });
    await t.test('a SQL failure halfway through an HTTP ballot save rolls back earlier ballot writes',async()=>{
      const br=await bracket(a);
      const path=`/api/admin/brackets/${br.id}/matchups/${br.matches[0]}/ballots`;
      const loaded=await http(path,{cookie:a.owner.cookie});assert.equal(loaded.status,200);assert.equal(loaded.body.canEdit,true);
      await db.pool.query(`CREATE TRIGGER integration_reject_vote BEFORE INSERT ON votes FOR EACH ROW BEGIN IF NEW.user_id=${a.member.id} AND NEW.matchup_id=${br.matches[0]} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Integration rollback failure'; END IF; END`);
      try {
        const result=await http(path,{cookie:a.owner.cookie,method:'PUT',body:{revision:loaded.body.revision,ballots:[{userId:a.owner.id,selectedEntryId:br.entries[0]},{userId:a.member.id,selectedEntryId:br.entries[0]}],tieBreakEntryId:null}});
        assert.equal(result.status,500);
        const [[row]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE matchup_id=?',[br.matches[0]]);assert.equal(Number(row.total),0);
      } finally {await db.pool.query('DROP TRIGGER integration_reject_vote');}
    });
    await db.pool.query('CREATE TABLE integration_winner_writes (matchup_id BIGINT UNSIGNED NOT NULL,winner_entry_id BIGINT UNSIGNED NOT NULL)');
    await db.pool.query(`CREATE TRIGGER integration_audit_winner AFTER UPDATE ON matchups FOR EACH ROW BEGIN
      IF NEW.winner_entry_id IS NOT NULL THEN INSERT INTO integration_winner_writes (matchup_id,winner_entry_id) VALUES (NEW.matchup_id,NEW.winner_entry_id); END IF; END`);
    await t.test('simultaneous HTTP participant votes persist once and parallel refreshes advance winners once',async()=>{
      const br=await bracket(a);
      const results=await Promise.all([vote(br,a.owner,0),vote(br,a.member,0),vote(br,a.owner,1),vote(br,a.member,1)]);
      assert.deepEqual(results.map(r=>r.status),[200,200,200,200]);
      const reads=await Promise.all(Array.from({length:4},()=>http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})));assert.ok(reads.every(r=>r.status===200));
      const [rows]=await db.pool.execute('SELECT matchup_id,winner_entry_id,song_a_entry_id,song_b_entry_id FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);
      assert.equal(rows[0].winner_entry_id,br.entries[0]);assert.equal(rows[1].winner_entry_id,br.entries[2]);assert.equal(rows[2].song_a_entry_id,br.entries[0]);assert.equal(rows[2].song_b_entry_id,br.entries[2]);assert.equal(rows[2].winner_entry_id,null);
      const [[count]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE bracket_id=?',[br.id]);assert.equal(Number(count.total),4);
      const [before]=await db.pool.execute('SELECT * FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);
      await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});
      const [after]=await db.pool.execute('SELECT * FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);assert.deepEqual(after,before);
      const [writes]=await db.pool.execute('SELECT matchup_id,COUNT(*) AS total FROM integration_winner_writes WHERE matchup_id IN (?,?) GROUP BY matchup_id ORDER BY matchup_id',[br.matches[0],br.matches[1]]);
      assert.equal(writes.length,2);assert.ok(writes.every(row=>Number(row.total)===1));
    });
    await t.test('commissioners and members see why the higher seed won a decided tie', async () => {
      const br = await bracket(a);
      await db.pool.execute("UPDATE brackets SET tiebreaker_option='seed' WHERE bracket_id=?", [br.id]);
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?", [br.id, a.member.id]);
      assert.equal((await vote(br, a.owner, 0, br.entries[0])).status, 200);
      assert.equal((await vote(br, a.member, 0, br.entries[1])).status, 200);
      const advanced = await http(`/api/admin/brackets/${br.id}/advance-week`, {
        cookie: a.member.cookie, method: 'POST', body: {weekId: br.weeks[0], nextClosesAt: null}
      });
      assert.equal(advanced.status, 200);
      // Simulate an older zero-ballot result without a saved method.
      await db.pool.execute('UPDATE matchups SET winner_entry_id=?,decided_tiebreaker=NULL,random_tiebreaker_vote_entry_id=NULL WHERE matchup_id=?', [br.entries[2],br.matches[1]]);
      for (const role of ['commissioner', 'member']) {
        await db.pool.execute('UPDATE bracket_members SET bracket_role=? WHERE bracket_id=? AND user_id=?', [role, br.id, a.member.id]);
        const response = await http(`/api/brackets/${br.id}/voting`, {cookie: a.member.cookie});
        assert.equal(response.body.canManage, role === 'commissioner');
        assert.equal(response.status, 200);
        const matchups = response.body.weeks[0].matchups;
        assert.deepEqual(matchups.map(match => match.winnerEntryId), [br.entries[0], br.entries[2]]);
        assert.ok(matchups.every(match => match.tieExplanation?.includes('The higher-ranked seed won the tiebreaker.')));
      }
    });

    await t.test('two HTTP manual advancement requests cannot apply the same week transition twice',async()=>{
      const br=await bracket(a);
      // Keep both matchups tied so the transaction also records one random tiebreak per matchup.
      for(let i=0;i<2;i++)for(const [user,entry] of [[a.owner,br.entries[i*2]],[a.member,br.entries[i*2+1]]])await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[i],user.id,entry]);
      const path=`/api/admin/brackets/${br.id}/advance-week`,body={weekId:br.weeks[0],nextClosesAt:null};
      const results=await Promise.all([http(path,{cookie:a.owner.cookie,method:'POST',body}),http(path,{cookie:a.owner.cookie,method:'POST',body})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
      const [winners]=await db.pool.execute('SELECT winner_entry_id,random_tiebreaker_vote_entry_id FROM matchups WHERE bracket_id=? AND week_id=?',[br.id,br.weeks[0]]);
      assert.ok(winners.every(row=>row.winner_entry_id!=null && row.winner_entry_id===row.random_tiebreaker_vote_entry_id));
      const [before]=await db.pool.execute('SELECT * FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'POST',body})).status,409);
      const [after]=await db.pool.execute('SELECT * FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);assert.deepEqual(after,before);
      const [writes]=await db.pool.execute('SELECT matchup_id,COUNT(*) AS total FROM integration_winner_writes WHERE matchup_id IN (?,?) GROUP BY matchup_id ORDER BY matchup_id',[br.matches[0],br.matches[1]]);
      assert.equal(writes.length,2);assert.ok(writes.every(row=>Number(row.total)===1));
    });
    await t.test('advance week saves every upcoming session atomically without shifting custom durations',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/advance-week`;
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      await db.pool.execute('UPDATE brackets SET session_duration_minutes=60 WHERE bracket_id=?',[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE bracket_weeks SET week_number=3,opens_at=DATE_ADD(NOW(6),INTERVAL 2 HOUR),closes_at=DATE_ADD(NOW(6),INTERVAL 3 HOUR) WHERE week_id=?',[br.weeks[1]]);
      const [[round]]=await db.pool.execute('SELECT round_id FROM bracket_weeks WHERE week_id=?',[br.weeks[0]]);
      const [middle]=await db.pool.execute('INSERT INTO bracket_weeks (bracket_id,round_id,week_number,opens_at,closes_at) VALUES (?,?,2,DATE_ADD(NOW(6),INTERVAL 1 HOUR),DATE_ADD(NOW(6),INTERVAL 2 HOUR))',[br.id,round.round_id]);
      await db.pool.execute('UPDATE matchups SET week_id=? WHERE matchup_id=?',[middle.insertId,br.matches[1]]);
      const snapshot=async()=>(await db.pool.execute('SELECT * FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]))[0];
      const before=await snapshot();
      assert.equal((await http(path,{cookie:b.owner.cookie})).status,404);
      const loaded=await http(path,{cookie:a.member.cookie});assert.equal(loaded.status,200);
      const plan=loaded.body;assert.equal(plan.sessions.length,2);assert.ok(plan.sessions.every(row=>row.weekNumber>plan.weekNumber));
      assert.equal(plan.noTimer,false);
      assert.deepEqual(plan.waitingOn,[
        {userId:a.owner.id,displayName:'super 0'},
        {userId:a.member.id,displayName:'viewer 0'}
      ]);
      assert.deepEqual(await snapshot(),before);
      const date=hours=>new Date(Date.now()+hours*3600000).toISOString();
      const boundary=date(2),sessions=plan.sessions.map((row,i)=>({weekId:row.weekId,opensAt:i?boundary:date(1),closesAt:i?date(5):boundary}));
      const body={weekId:plan.weekId,revision:plan.revision,nextStartsNow:false,sessions};
      assert.equal((await http(path,{cookie:a.member.cookie,method:'POST',body:{...body,revision:'stale'}})).status,409);
      assert.equal((await http(path,{cookie:a.member.cookie,method:'POST',body:{...body,sessions:sessions.map((row,i)=>i?{...row,opensAt:sessions[0].opensAt}:row)}})).status,400);
      assert.deepEqual(await snapshot(),before,'invalid dates do not close the current session');
      const saved=await http(path,{cookie:a.member.cookie,method:'POST',body});assert.equal(saved.status,200,JSON.stringify(saved.body));
      const after=await snapshot();
      for(let i=0;i<sessions.length;i++) {
        assert.equal(new Date(after[i+1].opens_at).getTime(),new Date(sessions[i].opensAt).getTime());
        assert.equal(new Date(after[i+1].closes_at).getTime(),new Date(sessions[i].closesAt).getTime());
      }
      const [[winner]]=await db.pool.execute('SELECT winner_entry_id FROM matchups WHERE matchup_id=?',[br.matches[0]]);assert.ok(winner.winner_entry_id);
      assert.equal((await http(path,{cookie:a.member.cookie,method:'POST',body})).status,409);
    });
    await t.test('reverting a past session preserves earlier votes and reopens voting',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/sessions`,cookie=a.owner.cookie;
      await db.pool.execute('UPDATE brackets SET session_duration_minutes=60 WHERE bracket_id=?',[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=DATE_SUB(NOW(),INTERVAL 30 SECOND) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE bracket_weeks SET week_number=3 WHERE week_id=?',[br.weeks[1]]);
      const [[first]]=await db.pool.execute('SELECT round_id FROM bracket_weeks WHERE week_id=?',[br.weeks[0]]);
      const [second]=await db.pool.execute('INSERT INTO bracket_weeks (bracket_id,round_id,week_number,opens_at,closes_at) VALUES (?,?,2,DATE_SUB(NOW(),INTERVAL 30 SECOND),DATE_SUB(NOW(),INTERVAL 1 SECOND))',[br.id,first.round_id]);
      await db.pool.execute('UPDATE matchups SET week_id=?,winner_entry_id=? WHERE matchup_id=?',[second.insertId,br.entries[3],br.matches[1]]);
      await db.pool.execute('UPDATE matchups SET winner_entry_id=? WHERE matchup_id=?',[br.entries[1],br.matches[0]]);
      await db.pool.execute('UPDATE matchups SET song_a_entry_id=?,song_b_entry_id=? WHERE matchup_id=?',[br.entries[1],br.entries[3],br.matches[2]]);
      for(const [index,entry] of [[0,br.entries[1]],[1,br.entries[3]],[2,br.entries[1]]])
        await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[index],a.owner.id,entry]);
      const data=(await http(path,{cookie})).body;
      const body={revision:data.revision,weekId:Number(second.insertId)};
      const revert=(user,payload)=>http(`${path}/revert`,{cookie:user,method:'POST',body:payload});
      assert.equal((await revert(a.member.cookie,body)).status,404);
      assert.equal((await revert(cookie,{...body,revision:'stale'})).status,409);
      const response=await revert(cookie,body);
      assert.equal(response.status,200,JSON.stringify(response.body));
      assert.deepEqual(response.body.sessions.map(row=>row.state),['Decided','Voting','Upcoming']);
      const [votes]=await db.pool.execute('SELECT matchup_id FROM votes WHERE bracket_id=?',[br.id]);
      assert.deepEqual(votes.map(row=>Number(row.matchup_id)),[br.matches[0]]);
      const [matchups]=await db.pool.execute('SELECT song_a_entry_id,song_b_entry_id,winner_entry_id FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]);
      assert.deepEqual(matchups.map(row=>row.winner_entry_id),[br.entries[1],null,null]);
      assert.equal(matchups[2].song_a_entry_id,br.entries[1]);
      assert.equal(matchups[2].song_b_entry_id,br.entries[2]);
      assert.equal((await revert(cookie,body)).status,409);
    });
    await t.test('untimed advance lists accepted participants with incomplete voting',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/advance-week`,cookie=a.owner.cookie;
      await db.pool.execute("UPDATE bracket_members SET invitation_status='accepted' WHERE bracket_id=?",[br.id]);
      const [extra]=await db.pool.execute("INSERT INTO users (group_id,email,display_name,user_role) VALUES (?,?,'Pending voter','viewer')",[a.id,'advance-pending@integration.example']);
      await db.pool.execute("INSERT INTO bracket_members (bracket_id,group_id,user_id,invitation_status) VALUES (?,?,?,'pending')",[br.id,a.id,extra.insertId]);
      assert.equal((await vote(br,a.owner,0)).status,200);
      assert.equal((await vote(br,a.owner,1)).status,200);
      assert.equal((await vote(br,a.member,0)).status,200);
      assert.equal((await http(path,{cookie:a.member.cookie})).status,404);
      const response=await http(path,{cookie});
      assert.equal(response.status,200);
      assert.equal(response.body.noTimer,true);
      assert.deepEqual(response.body.waitingOn,[{userId:a.member.id,displayName:'viewer 0'}]);
      const advanced=await http(path,{cookie,method:'POST',body:{weekId:response.body.weekId,nextClosesAt:null}});
      assert.equal(advanced.status,200,JSON.stringify(advanced.body));
      const [[next]]=await db.pool.execute('SELECT opens_at,closes_at FROM bracket_weeks WHERE week_id=?',[br.weeks[1]]);
      assert.ok(next.opens_at);
      assert.equal(next.closes_at,null);
    });
    await t.test('advance schedule opens next untimed session now and rolls back unresolved ties',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/advance-week`;
      const plan=(await http(path,{cookie:a.owner.cookie})).body;
      const body={weekId:plan.weekId,revision:plan.revision,nextStartsNow:true,sessions:plan.sessions.map(({weekId,opensAt,closesAt})=>({weekId,opensAt,closesAt}))};
      assert.equal((await http(path,{cookie:a.member.cookie,method:'POST',body})).status,404);
      await db.pool.execute("UPDATE brackets SET tiebreaker_option='admin_pick' WHERE bracket_id=?",[br.id]);
      const [extra]=await db.pool.execute("INSERT INTO users (group_id,email,display_name,user_role) VALUES (?,?,'Extra voter','viewer')",[a.id,'advance-tie-voter@integration.example']);
      await db.pool.execute('INSERT INTO bracket_members (bracket_id,group_id,user_id) VALUES (?,?,?)',[br.id,a.id,extra.insertId]);
      await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW()),(?,?,?,?,NOW())',
        [br.id,br.matches[0],a.member.id,br.entries[0],br.id,br.matches[0],extra.insertId,br.entries[1]]);
      const before=(await db.pool.execute('SELECT * FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]))[0];
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'POST',body})).status,409);
      assert.deepEqual((await db.pool.execute('SELECT * FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]))[0],before);
      await db.pool.execute('DELETE FROM votes WHERE bracket_id=?',[br.id]);
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'POST',body})).status,200);
      const [draws]=await db.pool.execute('SELECT decided_tiebreaker,winner_entry_id,random_tiebreaker_vote_entry_id FROM matchups WHERE week_id=?',[br.weeks[0]]);
      assert.equal(draws.length,2);
      assert.ok(draws.every(row=>row.decided_tiebreaker==='random' && row.winner_entry_id===row.random_tiebreaker_vote_entry_id));
      const [after]=await db.pool.execute('SELECT opens_at,closes_at FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]);
      assert.equal(new Date(after[0].closes_at).getTime(),new Date(after[1].opens_at).getTime());assert.equal(after[1].closes_at,null);
    });
    await t.test('duplicating excludes votes and invitations, including after selecting draft participants',async()=>{
      const source=await bracket(a);
      assert.equal((await vote(source,a.member)).status,200);
      const copied=await http(`/api/admin/brackets/${source.id}/duplicate`,{cookie:a.owner.cookie,method:'POST',body:{participantIds:[a.member.id],participantRoles:{[a.member.id]:'commissioner'}}});
      assert.equal(copied.status,201);assert.equal(copied.body.status,'draft');
      const id=copied.body.bracketId;
      const [[counts]]=await db.pool.execute('SELECT (SELECT COUNT(*) FROM votes WHERE bracket_id=?) AS votes,(SELECT COUNT(*) FROM bracket_members WHERE bracket_id=?) AS members,(SELECT COUNT(*) FROM matchups WHERE bracket_id=?) AS matchups',[id,id,id]);
      assert.deepEqual([Number(counts.votes),Number(counts.members),Number(counts.matchups)],[0,0,0]);
      assert.equal((await http(`/api/admin/brackets/${id}/participants`,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.member.id],participantRoles:{[a.member.id]:'commissioner'}}})).status,200);
      const delivered=[];
      const sent=await sendBracketInvitations(db.pool,id,{deliver:async message=>delivered.push(message),env:{APP_URL:'https://thesongshowdown.com',RESEND_API_KEY:'fake',EMAIL_FROM:'sender@example.com'}});
      assert.deepEqual(sent,{sent:0,failed:0});assert.equal(delivered.length,0);
      const [[original]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE bracket_id=?',[source.id]);assert.equal(Number(original.total),1);
    });

    await t.test('super can delete a voted active bracket and all its dependent records atomically',async()=>{
      const br=await bracket(a,{finale:true}),other=await bracket(a);
      await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW())',[br.id,br.matches[0],a.member.id,br.entries[0]]);
      await db.pool.execute('UPDATE matchups SET winner_entry_id=? WHERE matchup_id=?',[br.entries[0],br.matches[0]]);
      await db.pool.execute('INSERT INTO matchup_reported_totals (bracket_id,matchup_id,votes_a,votes_b) VALUES (?,?,1,0)',[br.id,br.matches[0]]);
      const [album]=await db.pool.execute("INSERT INTO bracket_albums (bracket_id,title) VALUES (?,'Delete test album')",[br.id]);
      await db.pool.execute('UPDATE bracket_songs SET bracket_album_id=? WHERE bracket_song_id=?',[album.insertId,br.entries[0]]);
      await db.pool.execute("INSERT INTO bracket_playlists (bracket_id,week_id,playlist_name,playlist_url) VALUES (?,?,'Delete test','https://example.com/playlist')",[br.id,br.weeks[0]]);
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const path=`/api/admin/brackets/${br.id}`;
      assert.equal((await http(path,{cookie:a.member.cookie,method:'DELETE'})).status,403);
      assert.equal((await http(path,{cookie:b.owner.cookie,method:'DELETE'})).status,404);
      const [ownedSongs]=await db.pool.execute('SELECT song_id FROM bracket_songs WHERE bracket_id=? ORDER BY song_id',[br.id]);
      const sharedId=ownedSongs[0].song_id;
      await db.pool.execute('UPDATE bracket_songs SET song_id=? WHERE bracket_song_id=?',[sharedId,other.entries[0]]);
      const [[songsBefore]]=await db.pool.execute('SELECT COUNT(*) AS total FROM songs');
      const [[usersBefore]]=await db.pool.execute('SELECT COUNT(*) AS total FROM users');
      const result=await http(path,{cookie:a.owner.cookie,method:'DELETE'});assert.equal(result.status,200,JSON.stringify(result.body));
      for(const table of ['brackets','votes','matchup_reported_totals','matchups','bracket_finale_sessions','bracket_playlists','bracket_weeks','bracket_rounds','bracket_songs','bracket_albums','bracket_members']) {
        const [[row]]=await db.pool.execute(`SELECT COUNT(*) AS total FROM ${table} WHERE bracket_id=?`,[br.id]);assert.equal(Number(row.total),0,table);
      }
      const [[songsAfter]]=await db.pool.execute('SELECT COUNT(*) AS total FROM songs');assert.equal(Number(songsAfter.total),Number(songsBefore.total)-3);
      const [retained]=await db.pool.execute('SELECT song_id FROM songs WHERE song_id IN (?,?,?,?)',ownedSongs.map(row=>row.song_id));
      assert.deepEqual(retained.map(row=>Number(row.song_id)),[Number(sharedId)]);
      const [[usersAfter]]=await db.pool.execute('SELECT COUNT(*) AS total FROM users');assert.equal(usersAfter.total,usersBefore.total);
      assert.equal((await http(`/api/admin/brackets/${other.id}`,{cookie:a.owner.cookie})).status,200);
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'DELETE'})).status,404);
    });
    await t.test('failed bracket deletion rolls back votes and tournament records',async()=>{
      const br=await bracket(a);
      assert.equal((await vote(br,a.member)).status,200);
      const [songsBefore]=await db.pool.execute('SELECT song_id FROM bracket_songs WHERE bracket_id=? ORDER BY song_id',[br.id]);
      await db.pool.query(`CREATE TRIGGER integration_reject_delete BEFORE DELETE ON brackets FOR EACH ROW BEGIN IF OLD.bracket_id=${br.id} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Integration deletion failure'; END IF; END`);
      try {
        assert.equal((await http(`/api/admin/brackets/${br.id}`,{cookie:a.owner.cookie,method:'DELETE'})).status,500);
        const [[votes]]=await db.pool.execute('SELECT COUNT(*) AS total FROM votes WHERE bracket_id=?',[br.id]);assert.equal(Number(votes.total),1);
        const [[matches]]=await db.pool.execute('SELECT COUNT(*) AS total FROM matchups WHERE bracket_id=?',[br.id]);assert.equal(Number(matches.total),3);
        const [[link]]=await db.pool.execute('SELECT next_matchup_id FROM matchups WHERE matchup_id=?',[br.matches[0]]);assert.equal(Number(link.next_matchup_id),br.matches[2]);
        assert.equal((await http(`/api/admin/brackets/${br.id}`,{cookie:a.owner.cookie})).status,200);
        const [retained]=await db.pool.execute('SELECT s.song_id FROM songs s JOIN bracket_songs bs ON bs.song_id=s.song_id WHERE bs.bracket_id=? ORDER BY s.song_id',[br.id]);
        assert.deepEqual(retained,songsBefore);
      } finally { await db.pool.query('DROP TRIGGER integration_reject_delete'); }
    });

    await t.test('admin can restore a declined participant without bypassing start time or resending an invite',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE brackets SET start_at=DATE_ADD(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=?",[br.id]);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='declined',invitation_delivery='sent',invitation_sent_at=NOW(),invitation_responded_at=DATE_SUB(NOW(),INTERVAL 1 HOUR) WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const path=`/api/admin/brackets/${br.id}/participants`;
      const body={participantIds:[a.owner.id,a.member.id],invitationChanges:[{userId:a.member.id,previousStatus:'declined',status:'accepted'}]};
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,404);
      assert.equal((await http(path,{cookie:a.member.cookie,method:'PUT',body})).status,404);
      assert.equal((await http(path,{cookie:b.owner.cookie,method:'PUT',body})).status,404);
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body:{...body,invitationChanges:[{userId:b.member.id,previousStatus:'declined',status:'accepted'}]}})).status,400);
      const result=await http(path,{cookie:a.owner.cookie,method:'PUT',body});assert.equal(result.status,200,JSON.stringify(result.body));
      const invitation=(await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie})).body;
      assert.equal(invitation.invitationStatus,'accepted');assert.equal(invitation.canAccess,true);
      const view=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});assert.equal(view.status,200);assert.equal(view.body.isUpcoming,true);
      assert.equal(view.body.invitationStatuses,undefined);
      assert.equal((await vote(br,a.member)).status,409);
      const listed=(await http('/api/my/brackets',{cookie:a.member.cookie})).body.brackets.find(row=>row.bracketId===br.id);assert.equal(listed.navigationStatus,'upcoming');
      const [[member]]=await db.pool.execute('SELECT invitation_delivery,invitation_sent_at,invitation_responded_at,bracket_role FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);
      assert.equal(member.bracket_role,'member');assert.equal(member.invitation_delivery,'sent');assert.ok(member.invitation_sent_at);assert.ok(member.invitation_responded_at);
      let emails=0;assert.deepEqual(await sendBracketInvitations(db.pool,br.id,{deliver:async()=>emails++}),{sent:0,failed:0});assert.equal(emails,0);
      const email='commissioner-status@integration.example';
      const [actor]=await db.pool.execute("INSERT INTO users (group_id,email,display_name,user_role,password_hash) VALUES (?,?,'Commissioner','viewer',?)",[a.id,email,passwordHash]);
      await db.pool.execute("INSERT INTO bracket_members (bracket_id,group_id,user_id,bracket_role,invitation_status) VALUES (?,?,?,'commissioner','accepted')",[br.id,a.id,actor.insertId]);
      const login=await http('/api/auth/login',{method:'POST',body:{username:email,password}});assert.equal(login.status,200);
      const commissionerBody={participantIds:[a.owner.id,a.member.id,Number(actor.insertId)],invitationChanges:[{userId:a.member.id,previousStatus:'accepted',status:'declined'}]};
      assert.equal((await http(path,{cookie:login.cookie,method:'PUT',body:commissionerBody})).status,403);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie})).body.invitationStatus,'accepted');
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body:commissionerBody})).status,200);
      const commissionerView=await http(`/api/brackets/${br.id}/voting`,{cookie:login.cookie});
      assert.equal(commissionerView.status,200);
      assert.equal(commissionerView.body.isUpcoming,true);
      assert.equal(commissionerView.body.isCommissioner,true);
      assert.ok(commissionerView.body.invitationStatuses.some(row=>row.userId===a.member.id && row.status==='declined'));
      assert.ok(commissionerView.body.invitationStatuses.some(row=>row.userId===Number(actor.insertId) && row.status==='accepted'));
      assert.ok(commissionerView.body.invitationStatuses.every(row=>!Object.hasOwn(row,'email')));
      assert.equal((await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie})).status,404);
      assert.equal((await http('/api/my/brackets',{cookie:a.member.cookie})).body.brackets.find(row=>row.bracketId===br.id)?.navigationStatus,'upcoming');
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body:{...commissionerBody,invitationChanges:body.invitationChanges}})).status,200);
      assert.equal((await http(`/api/brackets/${br.id}/invitation`,{cookie:a.member.cookie})).body.invitationStatus,'accepted');
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body:{...commissionerBody,invitationChanges:[{userId:a.member.id,previousStatus:'accepted',status:'invalid'}]}})).status,400);
      // Stale edits must not override a fresh invitation or accept someone just added.
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const pendingView=await http(`/api/brackets/${br.id}/voting`,{cookie:login.cookie});
      assert.ok(pendingView.body.invitationStatuses.some(row=>row.userId===a.member.id && row.status==='pending'));
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body})).status,409);
      await db.pool.execute('DELETE FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body})).status,409);
      const [[missing]]=await db.pool.execute('SELECT COUNT(*) AS total FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);assert.equal(Number(missing.total),0);
    });

    await t.test('an accepted commissioner can add a viewer from the participant editor',async()=>{
      const br=await bracket(a);
      const path=`/api/admin/brackets/${br.id}/participants`;
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const newParticipant={displayName:'Modal participant',email:'modal-participant@integration.example'};
      const body={participantIds:[a.owner.id,a.member.id],newParticipant};
      assert.equal((await http(path,{cookie:b.owner.cookie,method:'PUT',body})).status,404);
      const added=await http(path,{cookie:a.member.cookie,method:'PUT',body});
      assert.equal(added.status,200,JSON.stringify(added.body));
      const {userId}=added.body.addedParticipant;
      assert.deepEqual(added.body.addedParticipant,{userId,...newParticipant});
      assert.ok(added.body.participantIds.includes(userId));
      const [[row]]=await db.pool.execute(`SELECT u.user_role,m.bracket_role,m.invitation_status
        FROM users u JOIN bracket_members m ON m.user_id=u.user_id AND m.group_id=u.group_id
        WHERE m.bracket_id=? AND u.user_id=?`,[br.id,userId]);
      assert.deepEqual(row,{user_role:'viewer',bracket_role:'member',invitation_status:'pending'});
      const duplicate=await http(path,{cookie:a.member.cookie,method:'PUT',body});
      assert.equal(duplicate.status,409);
      const [[retained]]=await db.pool.execute('SELECT user_id FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,userId]);
      assert.equal(retained.user_id,userId);
    });

    await t.test('a super can set an invitation when selecting a user and later remove them from the bracket',async()=>{
      const br=await bracket(a);
      const [created]=await db.pool.execute("INSERT INTO users (group_id,email,display_name,user_role) VALUES (?,?,?,'viewer')",
        [a.id,'selected-participant@integration.example','Selected participant']);
      const userId=Number(created.insertId);
      const path=`/api/admin/brackets/${br.id}/participants`;
      const body={participantIds:[a.owner.id,a.member.id,userId],invitationChanges:[{userId,previousStatus:null,status:'accepted'}]};
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body})).status,200);
      const [[invited]]=await db.pool.execute('SELECT invitation_status FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,userId]);
      assert.equal(invited.invitation_status,'accepted');
      assert.equal((await http(path,{cookie:a.owner.cookie,method:'PUT',body})).status,409);
      const removed=await http(path,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id,a.member.id]}});
      assert.equal(removed.status,200);
      assert.ok(!removed.body.participantIds.includes(userId));
      const [[account]]=await db.pool.execute('SELECT group_id FROM users WHERE user_id=?',[userId]);
      assert.equal(account.group_id,a.id);
    });

    await t.test('status emails follow committed changes only and mail failure leaves the status saved',async()=>{
      const br=await bracket(a);
      const path=`/api/admin/brackets/${br.id}/participants`;
      const update=(previousStatus,status)=>http(path,{cookie:a.owner.cookie,method:'PUT',body:{participantIds:[a.owner.id,a.member.id],invitationChanges:[{userId:a.member.id,previousStatus,status}]}});
      const start=statusNotifications.length;
      let result=await update('accepted','declined');assert.equal(result.status,200);assert.deepEqual(result.body.statusEmails,{sent:1,failed:0});
      assert.equal(statusNotifications.length,start+1);assert.equal(statusNotifications.at(-1).email,a.member.email);assert.equal(statusNotifications.at(-1).status,'declined');
      result=await update('declined','accepted');assert.equal(result.status,200);assert.equal(statusNotifications.at(-1).status,'accepted');
      result=await update('accepted','accepted');assert.equal(result.status,200);assert.deepEqual(result.body.statusEmails,{sent:0,failed:0});assert.equal(statusNotifications.length,start+2);
      result=await update('declined','accepted');assert.equal(result.status,409);assert.equal(statusNotifications.length,start+2);
      failStatusNotification=true;
      try {
        result=await update('accepted','declined');assert.equal(result.status,200);assert.deepEqual(result.body.statusEmails,{sent:0,failed:1});
        const [[saved]]=await db.pool.execute('SELECT invitation_status FROM bracket_members WHERE bracket_id=? AND user_id=?',[br.id,a.member.id]);assert.equal(saved.invitation_status,'declined');
      }finally{failStatusNotification=false;}
      assert.equal(statusNotifications.length,start+2);
    });

    await t.test('session notifications respect timing, consent, retries, and concurrent workers',async()=>{
      const br=await bracket(a);
      const env={NODE_ENV:'production',APP_URL:'https://thesongshowdown.com',RESEND_API_KEY:'fake',EMAIL_FROM:'sender@example.com'};
      const messages=[];
      const deliver=async(message,options)=>{messages.push({message,key:options.idempotencyKey});};
      await db.pool.execute('UPDATE session_email_settings SET enabled_at=NOW(6),winner_enabled_at=NOW(6) WHERE settings_id=1');
      await db.pool.execute("UPDATE brackets SET start_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR) WHERE bracket_id=?",[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=NOW(6),closes_at=DATE_ADD(NOW(6),INTERVAL 2 HOUR) WHERE week_id=?',[br.weeks[0]]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0);
      await db.pool.execute('UPDATE brackets SET start_at=NOW(6),paused_at=NOW(6) WHERE bracket_id=?',[br.id]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='declined' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      await db.pool.execute('UPDATE brackets SET paused_at=NULL WHERE bracket_id=?',[br.id]);
      await Promise.all([processSessionEmails(db.pool,{env,deliver}),processSessionEmails(db.pool,{env,deliver})]);
      assert.equal(messages.length,1);assert.doesNotMatch(messages[0].message.text,/has ended/);assert.equal(messages[0].message.to,a.owner.email);assert.match(messages[0].message.text,/You have until/);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='pending' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0);
      await db.pool.execute("UPDATE bracket_members SET invitation_status='accepted' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      const keys=[];
      const failed=await processSessionEmails(db.pool,{env,deliver:async(message,options)=>{keys.push(options.idempotencyKey);throw Error('Test mail outage');}});
      assert.equal(failed.failed,1);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0,'retry cooldown');
      await db.pool.execute("UPDATE session_email_deliveries SET attempt_at=DATE_SUB(NOW(6),INTERVAL 2 MINUTE) WHERE bracket_id=? AND delivery_status='pending'",[br.id]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,1);assert.equal(messages.at(-1).key,keys[0]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NOW(6) WHERE week_id=?',[br.weeks[0]]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0,'no separate session-end message');
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,0);
      await db.pool.execute("INSERT INTO session_email_deliveries (delivery_id,bracket_id,week_id,user_id,event_type) VALUES (UUID(),?,?,?,'end')",[br.id,br.weeks[0],a.owner.id]);
      await processSessionEmails(db.pool,{env,deliver});
      const [[oldEnd]]=await db.pool.execute("SELECT delivery_status FROM session_email_deliveries WHERE bracket_id=? AND event_type='end'",[br.id]);
      assert.equal(oldEnd.delivery_status,'skipped');
      // A new untimed session opens only after every feeder winner is known.
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE bracket_id=? AND week_id=?',[br.id,br.weeks[0]]);
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=NOW(6),closes_at=NULL WHERE week_id=?',[br.weeks[1]]);
      assert.equal((await processSessionEmails(db.pool,{env,deliver})).sent,2);assert.ok(messages.slice(-2).every(m=>m.message.text.includes('no fixed deadline')));
      assert.ok(messages.slice(-2).every(m=>m.message.text.includes('Session 1 has ended.') && m.message.text.includes('Session 2 (Championship) begins now!')));
      // Deleting the bracket removes its delivery records along with the sessions.
      assert.equal((await http(`/api/admin/brackets/${br.id}`,{cookie:a.owner.cookie,method:'DELETE'})).status,200);
      const [[count]]=await db.pool.execute('SELECT COUNT(*) AS total FROM session_email_deliveries WHERE bracket_id=?',[br.id]);assert.equal(Number(count.total),0);
    });

    await t.test('voting reminders wait for the configured time and reach only participants with votes left',async()=>{
      const br=await bracket(a);
      await db.pool.execute("UPDATE brackets SET voting_reminder_hours=12,start_at=DATE_SUB(NOW(6),INTERVAL 25 HOUR) WHERE bracket_id=?",[br.id]);
      await db.pool.execute(`UPDATE bracket_weeks SET opens_at=DATE_SUB(NOW(6),INTERVAL 24 HOUR),
        closes_at=TIMESTAMPADD(HOUR,48,DATE_SUB(NOW(6),INTERVAL 24 HOUR)) WHERE week_id=?`,[br.weeks[0]]);
      for(const [user,index] of [[a.owner,0],[a.owner,1],[a.member,0]]) {
        await db.pool.execute('INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at) VALUES (?,?,?,?,NOW(6))',
          [br.id,br.matches[index],user.id,br.entries[index*2]]);
      }
      const env={SESSION_EMAILS_ENABLED:'true',RESEND_API_KEY:'test',EMAIL_FROM:'sender@example.com',APP_URL:'https://example.com'};
      const reminders=[];
      const deliver=async message=>{if(message.subject.includes('Voting reminder')) reminders.push(message);};
      const run=()=>processSessionEmails(db.pool,{env,deliver});
      await run();
      assert.equal(reminders.length,0,'voting closes in more than 12 hours');
      await db.pool.execute('UPDATE brackets SET voting_reminder_hours=36,paused_at=NOW(6) WHERE bracket_id=?',[br.id]);
      await run();
      assert.equal(reminders.length,0,'paused brackets send no reminder');
      await db.pool.execute('UPDATE brackets SET paused_at=NULL WHERE bracket_id=?',[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=TIMESTAMPADD(HOUR,47,opens_at) WHERE week_id=?',[br.weeks[0]]);
      await run();
      assert.equal(reminders.length,0,'a 47-hour session sends no reminder');
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=TIMESTAMPADD(HOUR,48,opens_at) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE brackets SET voting_reminder_hours=49 WHERE bracket_id=?',[br.id]);
      await run();
      assert.equal(reminders.length,0,'a reminder outside the voting window is not sent');
      await db.pool.execute('UPDATE brackets SET voting_reminder_hours=36 WHERE bracket_id=?',[br.id]);
      await Promise.all([run(),run()]);
      assert.equal(reminders.length,1);
      assert.equal(reminders[0].to,a.member.email);
      assert.match(reminders[0].text,/remaining picks/);
      await run();
      assert.equal(reminders.length,1,'an already delivered reminder is not sent twice');
    });

    await t.test('a bracket can be drafted, published, and edited with an optional title',async()=>{
      const cookie=a.owner.cookie;
      const draft=await http('/api/admin/brackets/draft',{cookie,method:'POST',body:{artist:'Theme-only bracket'}});
      assert.equal(draft.status,201,JSON.stringify(draft.body));
      const path=`/api/admin/brackets/${draft.body.bracketId}`;
      const setup={artist:'Theme-only bracket',songCount:4,songList:'Theme A\nTheme B\nTheme C\nTheme D',
        participantIds:[a.owner.id],participantRoles:{[a.owner.id]:'commissioner'},
        startAt:new Date(Date.now()+3600000).toISOString(),songsPerSession:2,sessionDurationMinutes:null};
      for(const body of [setup,{...setup,title:'Named bracket'},{...setup,title:'  '}]) {
        const saved=await http(path,{cookie,method:'PUT',body});
        assert.equal(saved.status,200,JSON.stringify(saved.body));
        const detail=await http(path,{cookie});
        assert.equal(detail.body.bracket.title,body.title?.trim()??'');
        assert.equal(detail.body.bracket.artist,setup.artist);
      }
    });

    await t.test('a completed bracket with no start date accepts logo-only edits without changing its results',async()=>{
      const br=await bracket(a,{complete:true});
      const path=`/api/admin/brackets/${br.id}/logo`;
      const logoUrl='https://example.com/beatles.png';
      await db.pool.execute('UPDATE brackets SET start_at=NULL WHERE bracket_id=?',[br.id]);
      const history=async()=>(await db.pool.execute('SELECT matchup_id,winner_entry_id FROM matchups WHERE bracket_id=? ORDER BY matchup_id',[br.id]))[0];
      const before=await history();
      const save=(cookie,body)=>http(path,{cookie,method:'PUT',body});
      assert.equal((await save(a.member.cookie,{logoUrl})).status,404);
      assert.equal((await save(a.owner.cookie,{logoUrl:'invalid'})).status,400);
      const response=await save(a.owner.cookie,{logoUrl});
      assert.equal(response.status,200,JSON.stringify(response.body));
      const [[stored]]=await db.pool.execute('SELECT start_at,status,logo_url FROM brackets WHERE bracket_id=?',[br.id]);
      assert.deepEqual(stored,{start_at:null,status:'complete',logo_url:logoUrl});
      assert.deepEqual(await history(),before);
    });

    await t.test('Commons logo credit survives drafts and publishing and clears when the image changes',async()=>{
      const cookie=a.owner.cookie;
      const logoUrl='https://upload.wikimedia.org/wikipedia/commons/a/ab/Example.png';
      const logoAttribution={imageUrl:logoUrl,title:'Example.png',sourceUrl:'https://commons.wikimedia.org/wiki/File:Example.png',
        creator:'Example Creator',credit:'Example Studio',licenseName:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/'};
      const draft=await http('/api/admin/brackets/draft',{cookie,method:'POST',body:{artist:'Artwork credit',logoUrl,logoAttribution}});
      assert.equal(draft.status,201,JSON.stringify(draft.body));
      const id=draft.body.bracketId,path=`/api/admin/brackets/${id}`;
      const getCredit=async url=>(await http(url,{cookie})).body.bracket.logoAttribution;
      assert.deepEqual(await getCredit(path),logoAttribution);
      const setup={artist:'Artwork credit',songCount:4,songList:'Art A\nArt B\nArt C\nArt D',logoUrl,
        participantIds:[a.owner.id],participantRoles:{[a.owner.id]:'commissioner'},
        startAt:new Date(Date.now()-60000).toISOString(),songsPerSession:2,sessionDurationMinutes:60};
      const save=body=>http(path,{cookie,method:'PUT',body});
      assert.equal((await save({...setup,logoAttribution})).status,200);
      assert.deepEqual(await getCredit(`/api/brackets/${id}/voting`),logoAttribution);
      const copy=await http(`${path}/duplicate`,{cookie,method:'POST',body:{}});
      assert.equal(copy.status,201);
      assert.deepEqual(await getCredit(`/api/admin/brackets/${copy.body.bracketId}`),logoAttribution);
      assert.equal((await save(setup)).status,200);
      assert.deepEqual(await getCredit(path),logoAttribution,'unchanged URL preserves credit for legacy clients');
      assert.equal((await save({...setup,logoUrl:'https://example.com/manual.png'})).status,200);
      assert.equal(await getCredit(path),null);
    });

    await t.test('automatic email preference survives draft, publishing, and live edits',async()=>{
      const draft=await http('/api/admin/brackets/draft',{cookie:a.owner.cookie,method:'POST',body:{title:'Email preference',artist:'Test',automaticEmailsDisabled:true,votingReminderHours:24}});
      assert.equal(draft.status,201);
      const id=draft.body.bracketId,path=`/api/admin/brackets/${id}`;
      assert.equal((await http(path,{cookie:a.owner.cookie})).body.bracket.automaticEmailsDisabled,true);
      const published=await http(path,{cookie:a.owner.cookie,method:'PUT',body:{title:'Email preference',artist:'Test',songCount:4,songList:'Mail A\nMail B\nMail C\nMail D',participantIds:[a.owner.id,a.member.id],participantRoles:{[a.owner.id]:'commissioner'},startAt:new Date(Date.now()-3600000).toISOString(),songsPerSession:2,sessionDurationMinutes:null,tiebreakerOption:'random',automaticEmailsDisabled:true,votingReminderHours:24}});
      assert.equal(published.status,200);
      assert.equal((await http(path,{cookie:a.owner.cookie})).body.bracket.votingReminderHours,24);
      const stored=(await http(path,{cookie:a.owner.cookie})).body.bracket;
      assert.equal(stored.automaticEmailsDisabled,true);
      const edited=await http(path,{cookie:a.owner.cookie,method:'PUT',body:{...stored,anonymous:!!stored.anonymous,automaticEmailsDisabled:false}});
      assert.equal(edited.status,200);
      assert.equal((await http(path,{cookie:a.owner.cookie})).body.bracket.automaticEmailsDisabled,false);
    });

    await t.test('automatic email setting is scoped and suppresses starts, ends, retries, and catch-up mail',async()=>{
      const br=await bracket(a), path=`/api/admin/brackets/${br.id}/automatic-emails`;
      await db.pool.execute('UPDATE brackets SET finale_start_round=2 WHERE bracket_id=?',[br.id]);
      const toggle=(cookie,disabled)=>http(path,{cookie,method:'PUT',body:{automaticEmailsDisabled:disabled}});
      assert.notEqual((await toggle(a.member.cookie,true)).status,200);
      assert.notEqual((await toggle(b.owner.cookie,true)).status,200);
      assert.equal((await toggle(a.owner.cookie,'true')).status,400);
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      assert.equal((await toggle(a.member.cookie,true)).status,200);
      const page=await http(`/api/brackets/${br.id}/voting`,{cookie:a.member.cookie});
      assert.equal(page.body.isCommissioner,true);assert.equal(Number(page.body.bracket.automaticEmailsDisabled),1);
      const env={NODE_ENV:'production',APP_URL:'https://example.com',RESEND_API_KEY:'fake',EMAIL_FROM:'sender@example.com'};
      const messages=[];const deliver=async m=>{if(m.text.includes(`/brackets/${br.id}`))messages.push(m);};
      await db.pool.execute('UPDATE session_email_settings SET enabled_at=NOW(6),winner_enabled_at=NOW(6) WHERE settings_id=1');
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=NOW(6),closes_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR) WHERE week_id=?',[br.weeks[0]]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NOW(6) WHERE week_id=?',[br.weeks[0]]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0);
      assert.equal((await toggle(a.member.cookie,false)).status,200);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0,'no catch-up after enabling');
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=NOW(6),closes_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR) WHERE week_id=?',[br.weeks[0]]);
      await processSessionEmails(db.pool,{env,deliver:async m=>{if(m.text.includes(`/brackets/${br.id}`))throw Error('Test failure');}});
      assert.equal((await toggle(a.owner.cookie,true)).status,200);
      await db.pool.execute("UPDATE session_email_deliveries SET attempt_at=DATE_SUB(NOW(6),INTERVAL 2 MINUTE) WHERE bracket_id=?",[br.id]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0,'queued retries are suppressed');
      await toggle(a.owner.cookie,false);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NOW(6) WHERE week_id=?',[br.weeks[0]]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,2,'future ends resume');
      await db.pool.execute("UPDATE bracket_members SET bracket_role='member' WHERE bracket_id=?",[br.id]);
    });

    await t.test('only the last of multiple online sessions announces the finale date',async()=>{
      const br=await bracket(a);
      const env={NODE_ENV:'production',APP_URL:'https://thesongshowdown.com',RESEND_API_KEY:'fake',EMAIL_FROM:'sender@example.com'};
      const messages=[];const deliver=async message=>{if(message.text.includes(`/brackets/${br.id}`))messages.push(message);};
      await db.pool.execute('UPDATE session_email_settings SET enabled_at=NOW(6),winner_enabled_at=NOW(6) WHERE settings_id=1');
      await db.pool.execute("UPDATE brackets SET finale_start_round=2,finale_at='2026-11-20' WHERE bracket_id=?",[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET week_number=3 WHERE week_id=?',[br.weeks[1]]);
      const [[first]]=await db.pool.execute('SELECT round_id FROM bracket_weeks WHERE week_id=?',[br.weeks[0]]);
      const [lastOnline]=await db.pool.execute('INSERT INTO bracket_weeks (bracket_id,round_id,week_number,opens_at) VALUES (?,?,2,DATE_SUB(NOW(6),INTERVAL 2 MINUTE))',[br.id,first.round_id]);
      await db.pool.execute('UPDATE matchups SET week_id=? WHERE matchup_id=?',[lastOnline.insertId,br.matches[1]]);
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=DATE_SUB(NOW(6),INTERVAL 2 MINUTE),closes_at=NOW(6) WHERE week_id=?',[br.weeks[0]]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0,'earlier session ends wait for the next start');
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE matchup_id=?',[br.matches[0]]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=NOW(6) WHERE week_id=?',[lastOnline.insertId]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,2);
      assert.ok(messages.slice(-2).every(m=>m.text.includes('last session held online') && m.text.includes('Friday, November 20, 2026') && m.text.includes('We hope to see you there!')));
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,2,'no repeated finale announcement');
    });

    await t.test('winner announcements include finale members and retry once without announcing historical brackets',async()=>{
      const env={NODE_ENV:'production',APP_URL:'https://thesongshowdown.com',RESEND_API_KEY:'fake',EMAIL_FROM:'sender@example.com'};
      const old=await bracket(a,{complete:true,finale:true});
      await db.pool.execute('UPDATE session_email_settings SET winner_enabled_at=NOW(6) WHERE settings_id=1');
      const br=await bracket(a,{finale:true});
      await db.pool.execute('UPDATE bracket_members SET non_finale_participant=FALSE WHERE bracket_id=?',[br.id]);
      const messages=[];
      const deliver=async(message,options)=>{if(message.subject.endsWith('We have a winner!'))messages.push({message,key:options.idempotencyKey});};
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,0,'unfinished and historical brackets excluded');
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE bracket_id=?',[br.id]);
      await db.pool.execute("UPDATE brackets SET status='complete',completed_at=NOW(6) WHERE bracket_id=?",[br.id]);
      const keys=[];
      await processSessionEmails(db.pool,{env,deliver:async(message,options)=>{if(message.text.includes(`/history/${br.id}`)){keys.push(options.idempotencyKey);throw Error('Test provider failure');}}});
      assert.equal(keys.length,2);
      await db.pool.execute("UPDATE session_email_deliveries SET attempt_at=DATE_SUB(NOW(6),INTERVAL 2 MINUTE) WHERE bracket_id=?",[br.id]);
      await Promise.all([processSessionEmails(db.pool,{env,deliver}),processSessionEmails(db.pool,{env,deliver})]);
      assert.equal(messages.length,2);
      assert.deepEqual(messages.map(m=>m.message.to).sort(),[a.owner.email,a.member.email].sort());
      assert.deepEqual(messages.map(m=>m.key).sort(),keys.sort());
      assert.ok(messages.every(m=>m.message.text.includes(`/history/${br.id}`)));
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,2);
      const disabled=await bracket(a,{finale:true});
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE bracket_id=?',[disabled.id]);
      await db.pool.execute("UPDATE brackets SET status='complete',completed_at=NOW(6),automatic_emails_disabled=TRUE WHERE bracket_id=?",[disabled.id]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,2,'automatic email opt-out honored');
      const optedOut=await bracket(a,{finale:true});
      await db.pool.execute("UPDATE bracket_members SET invitation_status='declined' WHERE bracket_id=? AND user_id=?",[optedOut.id,a.member.id]);
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE bracket_id=?',[optedOut.id]);
      await db.pool.execute("UPDATE brackets SET status='complete',completed_at=NOW(6) WHERE bracket_id=?",[optedOut.id]);
      await processSessionEmails(db.pool,{env,deliver});assert.equal(messages.length,3);assert.equal(messages.at(-1).message.to,a.owner.email);
    });

    await t.test('resume schedule previews the hold delay and saves commissioner dates atomically',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/resume`;
      await db.pool.execute("UPDATE bracket_members SET bracket_role='commissioner' WHERE bracket_id=? AND user_id=?",[br.id,a.member.id]);
      await db.pool.execute('UPDATE brackets SET session_duration_minutes=60,paused_at=DATE_SUB(NOW(6),INTERVAL 30 SECOND) WHERE bracket_id=?',[br.id]);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE bracket_weeks SET opens_at=DATE_ADD(NOW(6),INTERVAL 1 HOUR),closes_at=DATE_ADD(NOW(6),INTERVAL 2 HOUR) WHERE week_id=?',[br.weeks[1]]);
      const snapshot=async()=>({bracket:(await db.pool.execute('SELECT start_at,paused_at,status FROM brackets WHERE bracket_id=?',[br.id]))[0],weeks:(await db.pool.execute('SELECT * FROM bracket_weeks WHERE bracket_id=? ORDER BY week_number',[br.id]))[0],matches:(await db.pool.execute('SELECT * FROM matchups WHERE bracket_id=?',[br.id]))[0]});
      const before=await snapshot();
      assert.equal((await http(path,{cookie:b.owner.cookie})).status,404);
      const loaded=await http(path,{cookie:a.member.cookie});assert.equal(loaded.status,200,JSON.stringify(loaded.body));
      const plan=loaded.body;
      assert.equal(plan.sessions[0].startLocked,true);assert.equal(plan.sessions[1].startLocked,false);
      assert.ok(new Date(plan.sessions[0].closesAt)-new Date(before.weeks[0].closes_at)>=29000);
      assert.deepEqual(await snapshot(),before,'opening or cancelling a preview never changes the bracket');
      const sessions=plan.sessions.map(({weekId,opensAt,closesAt})=>({weekId,opensAt,closesAt}));
      sessions[1].opensAt=new Date(Date.now()+3*3600000).toISOString();sessions[1].closesAt=new Date(Date.now()+4*3600000).toISOString();
      const body={revision:plan.revision,pausedAt:plan.effectiveAt,sessions};
      const invalid=await http(path,{method:'POST',cookie:a.member.cookie,body:{...body,sessions:sessions.map((row,i)=>i?{...row,opensAt:sessions[0].opensAt}:row)}});
      assert.equal(invalid.status,400);assert.deepEqual(await snapshot(),before);
      assert.equal((await http(path,{method:'POST',cookie:a.member.cookie,body:{...body,revision:'stale'}})).status,409);
      const results=await Promise.all([http(path,{method:'POST',cookie:a.member.cookie,body}),http(path,{method:'POST',cookie:a.member.cookie,body})]);
      assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
      const after=await snapshot();assert.equal(after.bracket[0].paused_at,null);
      assert.deepEqual(after.matches,before.matches);
      for(let i=0;i<sessions.length;i++) {
        assert.equal(new Date(after.weeks[i].opens_at).getTime(),new Date(sessions[i].opensAt).getTime());
        assert.equal(new Date(after.weeks[i].closes_at).getTime(),new Date(sessions[i].closesAt).getTime());
      }
      assert.equal((await http(path,{cookie:a.member.cookie})).status,409);
    });
    await t.test('resume supports untimed sessions and protects completed sessions and member access',async()=>{
      const br=await bracket(a),path=`/api/admin/brackets/${br.id}/resume`;
      await db.pool.execute('UPDATE brackets SET paused_at=NOW(6) WHERE bracket_id=?',[br.id]);
      assert.equal((await http(path,{cookie:a.member.cookie})).status,404);
      const plan=(await http(path,{cookie:a.owner.cookie})).body;
      const body={revision:plan.revision,pausedAt:plan.effectiveAt,sessions:plan.sessions.map(({weekId,opensAt,closesAt})=>({weekId,opensAt,closesAt}))};
      assert.equal((await http(path,{method:'POST',cookie:a.member.cookie,body})).status,404);
      assert.equal((await http(path,{method:'POST',cookie:a.owner.cookie,body})).status,200);
      const [[next]]=await db.pool.execute('SELECT opens_at,closes_at FROM bracket_weeks WHERE week_id=?',[br.weeks[1]]);assert.equal(next.opens_at,null);assert.equal(next.closes_at,null);
      await db.pool.execute('UPDATE bracket_weeks SET closes_at=DATE_SUB(NOW(6),INTERVAL 1 SECOND) WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE week_id=?',[br.weeks[0]]);
      await db.pool.execute('UPDATE brackets SET paused_at=NOW(6) WHERE bracket_id=?',[br.id]);
      const completedPlan=(await http(path,{cookie:a.owner.cookie})).body;
      assert.equal(completedPlan.sessions[0].endLocked,true);
      const changed=completedPlan.sessions.map(({weekId,opensAt,closesAt},i)=>({weekId,opensAt:i?opensAt:new Date(Date.now()-7200000).toISOString(),closesAt}));
      assert.equal((await http(path,{method:'POST',cookie:a.owner.cookie,body:{revision:completedPlan.revision,pausedAt:completedPlan.effectiveAt,sessions:changed}})).status,409);
      const [[state]]=await db.pool.execute('SELECT paused_at FROM brackets WHERE bracket_id=?',[br.id]);assert.ok(state.paused_at);
    });
    await t.test('undecided voting slots are numbered across the sessions of each round',async()=>{
      const cookie=a.owner.cookie;
      const created=await http('/api/admin/brackets',{cookie,method:'POST',body:{
        artist:'Round slot labels',songCount:32,songList:Array.from({length:32},(_,i)=>`Slot test track ${i+1}`).join('\n'),
        participantIds:[a.owner.id,a.member.id],participantRoles:{[a.owner.id]:'commissioner'},
        startAt:new Date(Date.now()-60000).toISOString(),songsPerSession:2,sessionDurationMinutes:60,tiebreakerOption:'random'
      }});
      assert.equal(created.status,201,JSON.stringify(created.body));
      const response=await http(`/api/brackets/${created.body.bracketId}/voting`,{cookie});
      assert.equal(response.status,200,JSON.stringify(response.body));
      const round=number=>response.body.weeks.filter(week=>week.roundNumber===number).flatMap(week=>week.matchups);
      assert.equal(round(1)[0].bracketSongATitle,'Slot test track 1');
      assert.deepEqual(round(2).flatMap(match=>[match.bracketSongATitle,match.bracketSongBTitle]),
        Array.from({length:16},(_,i)=>`Sweet 16 Song ${i+1}`));
      assert.equal(round(2).at(-1).shortSongBLabel,'S16 Song 16');
      assert.equal(round(3)[0].bracketSongATitle,'Elite 8 Song 1');
      assert.equal(round(3)[0].shortSongBLabel,'E8 Song 2');
    });

    await t.test('finale randomized rounds hide every future slot until the full round is drawn',async()=>{
      const br=await bracket(a,{finale:true}),path=`/api/brackets/${br.id}`;
      await db.pool.execute("UPDATE brackets SET randomization_mode='each_round' WHERE bracket_id=?",[br.id]);
      const read=async()=>{const response=await http(path,{cookie:a.owner.cookie});assert.equal(response.status,200);return response.body;};
      let data=await read();assert.ok(data.rounds[0].matchups.every(match=>match.songA&&match.songB));
      const hidden=data=>{assert.equal(data.rounds[1].matchups[0].songA,null);assert.equal(data.rounds[1].matchups[0].songB,null);};
      hidden(data);
      // One winner has been propagated into a placeholder, but its drawn slot is still unknown.
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE matchup_id=?',[br.matches[0]]);
      hidden(await read());
      // Even all feeder winners do not reveal slots until the draw has been persisted.
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE matchup_id=?',[br.matches[1]]);
      hidden(await read());
      const connection=await db.pool.getConnection();
      try {await connection.beginTransaction();await randomizeReadyRounds(connection,br.id);await connection.commit();}
      catch(error){await connection.rollback();throw error;}finally{connection.release();}
      data=await read();const final=data.rounds[1].matchups[0];
      assert.deepEqual([final.songA.entryId,final.songB.entryId].sort((a,b)=>a-b),[br.entries[0],br.entries[2]].sort((a,b)=>a-b));
      const traditional=await bracket(a,{finale:true});
      await db.pool.execute('UPDATE matchups SET winner_entry_id=song_a_entry_id WHERE matchup_id=?',[traditional.matches[0]]);
      const traditionalData=(await http(`/api/brackets/${traditional.id}`,{cookie:a.owner.cookie})).body;
      assert.equal(traditionalData.rounds[1].matchups[0].songA.entryId,traditional.entries[0]);
      assert.equal(traditionalData.rounds[1].matchups[0].songB,null);
    });
    await t.test('legacy role migration preserves accounts and assigns bracket role defaults',async()=>{
      await db.pool.query("ALTER TABLE users MODIFY user_role ENUM('super','viewer','owner','member') NULL");
      await db.pool.query("UPDATE users SET user_role=CASE user_role WHEN 'super' THEN 'owner' WHEN 'viewer' THEN 'member' ELSE user_role END");
      await db.pool.query("ALTER TABLE users CHANGE user_role role ENUM('owner','member') NULL");
      await db.pool.query('ALTER TABLE bracket_members DROP COLUMN bracket_role');
      const sql=await readFile(new URL('../database/migrate_user_and_bracket_roles.sql',import.meta.url),'utf8');
      for(const statement of schemaStatements(sql))await db.pool.query(statement);
      const [users]=await db.pool.query('SELECT user_id,user_role FROM users WHERE user_id IN (?,?)',[a.owner.id,a.member.id]);
      assert.equal(users.find(u=>u.user_id===a.owner.id).user_role,'super');
      assert.equal(users.find(u=>u.user_id===a.member.id).user_role,'viewer');
      const [roles]=await db.pool.query('SELECT bm.bracket_role,u.user_role FROM bracket_members bm JOIN users u ON u.user_id=bm.user_id');
      assert.ok(roles.length>0);assert.ok(roles.every(r=>r.bracket_role===(r.user_role==='super'?'commissioner':'member')));
      assert.equal((await http('/api/auth/session',{cookie:a.owner.cookie})).body.user.user_role,'super');
    });
  } finally {
    try { await app.close(); }
    finally { await db.dispose(); }
  }
});
