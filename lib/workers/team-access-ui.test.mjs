import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const jsx=(type,props)=>({type,props});
const nodes=value=>!value||typeof value!=='object'?[]:Array.isArray(value)?value.flatMap(nodes):[value,...nodes(value.props?.children)];
const text=value=>value==null?'':typeof value!=='object'?String(value):Array.isArray(value)?value.map(text).join(''):text(value.props?.children);
function load(file,mocks={}){
 const exports={};
 const code=ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
 }).outputText;
 runInNewContext(code,{exports,require:name=>mocks[name]??{},Map,Set,console});return exports;
}
function hooks(){
 const state=[];let cursor=0;
 return{
  reset(){cursor=0;},
  react:{useEffect(){},useMemo:fn=>fn(),useRef:value=>({current:value}),useState(initial){
   const slot=cursor++;if(!(slot in state))state[slot]=typeof initial==='function'?initial():initial;
   return[state[slot],value=>{state[slot]=typeof value==='function'?value(state[slot]):value;}];
  }},
 };
}
const presets=load('./presets.ts');
const member={id:1,fullName:'Sample Foreman',title:'Foreman',category:'management',employmentType:'employee',
 profileId:'account',contactNumber:null,workHours:[8,8,8,8,8,8,0]};
const skilled={...member,id:2,fullName:'Sample Carpenter',title:'Carpenter',category:'skilled',profileId:null};
const group={id:1,name:'Site crew',memberIds:[1,2]};
const base={members:[member,skilled],assignments:[],accounts:[],memberGroups:[group],hoursWorked:[]};
const mocks={
 'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},
 'next/navigation':{useRouter:()=>({refresh(){},push(){},prefetch(){}}),usePathname:()=>'/foreman/team'},
 '@/components/portal/portal-context':{usePortal:()=>({basePath:'/foreman'})},
 '@/lib/workers/presets':presets,
 '@/components/team/availability':load('../../components/team/availability.tsx'),
 '@/components/ui/list-table':{SelectCell:'select-cell',SelectAllCell:'select-all',InitialsAvatar:'avatar'},
 '@/components/ui/modal':{Modal:'modal',ModalFooter:'footer'},
 '@/components/ui/confirm-dialog':{ConfirmDialog:'confirm-dialog'},
 '@/components/team/member-groups':{GroupsPanel:'groups'},
 '@/components/team/member-profile':{MemberProfile:'profile', SkilledWorkerAssignments:'skilled-worker-assignments'},
 '@/components/inventory/equipment-usage-badge':{EquipmentUsageBadge:'usage-badge'},
 '@/components/accounts/account-detail':{AccountDetail:'account-detail'},
 '@/components/team/member-form':{MemberForm:'member-form'},
};

test('Foreman sidebar includes Team while Accounts remains administrator-only',()=>{
 const h=hooks();
 const Sidebar=load('../../components/admin/sidebar.tsx',{...mocks,react:h.react}).PortalSidebar;
 const nav=nodes(Sidebar({basePath:'/foreman'}));
 assert.ok(nav.some(node=>node.props?.href==='/foreman/team'));
 assert.ok(!nav.some(node=>node.props?.href==='/foreman/accounts'));
 assert.ok(!nav.some(node=>node.props?.href==='/admin/accounts'));
});

test('Foreman Team page supplies member data with both management capabilities disabled',async()=>{
 const called=[];
 const readers={listWorkers:base.members,listAssignments:[],listMemberGroups:[group],listHoursWorked:[]};
 const data=Object.fromEntries(Object.entries(readers).map(([name,result])=>[name,async()=>{called.push(name);return result;}]));
 const Page=load('../../app/foreman/team/page.tsx',{...mocks,
  '@/lib/workers/data':data,'@/components/team/team-browser':{TeamBrowser:'team'},
  '@/lib/accounts/data':{listAccountsByRole:async()=>[]},
 }).default;
 const tree=nodes(await Page());const team=tree.find(node=>node.type==='team');
 assert.equal(team.props.canManageMembers,false);assert.equal(team.props.canManageGroups,false);
 assert.equal(team.props.members,base.members);assert.equal(team.props.memberGroups[0],group);
 assert.equal(team.props.accounts.length,0);assert.equal(called.length,4);
});

test('Foremen can filter categories, search and open profiles without member or group mutations',()=>{
 const h=hooks();
 const Team=load('../../components/team/team-browser.tsx',{...mocks,react:h.react}).TeamBrowser;
 const render=()=>{h.reset();return Team({...base,canManageMembers:false,canManageGroups:false});};
 let tree=render();
 assert.equal(nodes(tree).find(node=>node.type==='groups').props.canManage,false);
 assert.ok(!nodes(tree).some(node=>['select-all','select-cell','member-form'].includes(node.type)));
 assert.ok(!nodes(tree).some(node=>node.type==='button'&&['Add Member','Delete'].includes(text(node).trim())));
 assert.equal(nodes(tree).filter(node=>node.props?.role==='tab').length,4);
 nodes(tree).find(node=>node.props?.role==='tab'&&text(node).includes('Skilled Workers')).props.onClick();
 tree=render();assert.match(text(tree),/Sample Carpenter/);
 nodes(tree).find(node=>node.props?.['aria-label']==='Search members').props.onChange({target:{value:'missing'}});
 assert.match(text(render()),/No members match/);
 nodes(render()).find(node=>node.props?.['aria-label']==='Search members').props.onChange({target:{value:''}});
 const row=nodes(render()).find(node=>node.type==='tr'&&typeof node.props.onClick==='function');row.props.onClick();
 const profile=nodes(render()).find(node=>node.type==='profile');
 assert.equal(profile.props.member.id,2);assert.equal(profile.props.onEdit,undefined);
 assert.equal(nodes(render()).find(node=>node.type==='modal').props.menuItems,undefined);
});

test('Foremen can open group details with only Close; existing group managers retain editing controls',()=>{
 for(const canManage of [false,true]){
  const h=hooks();
  const Groups=load('../../components/team/member-groups.tsx',{...mocks,react:h.react}).GroupsPanel;
  const render=()=>{h.reset();return Groups({groups:[group],members:base.members,canManage});};
  let tree=render();assert.equal(nodes(tree).some(node=>node.props?.['aria-label']==='Add group'),canManage);
  nodes(tree).find(node=>node.props?.['aria-label']==='View Site crew').props.onClick();
  tree=render();assert.equal(nodes(tree).find(node=>node.type==='modal').props.open,true);
  const buttons=nodes(tree).filter(node=>node.type==='button').map(text);
  assert.equal(buttons.includes('Edit'),canManage);assert.equal(buttons.includes('Delete'),canManage);
  assert.equal(buttons.includes('Close'),!canManage);
 }
});

test('Project Managers retain group selection and Administrators retain member editing',()=>{
 for(const canManageMembers of [false,true]){
  const h=hooks();
  const Team=load('../../components/team/team-browser.tsx',{...mocks,react:h.react}).TeamBrowser;
  const render=()=>{h.reset();return Team({...base,canManageMembers});};
  let tree=render();assert.equal(nodes(tree).find(node=>node.type==='groups').props.canManage,true);
  nodes(tree).find(node=>node.props?.role==='tab'&&text(node).includes('Skilled Workers')).props.onClick();
  tree=render();assert.ok(nodes(tree).some(node=>node.type==='select-cell'));
  assert.equal(nodes(tree).some(node=>node.type==='button'&&text(node).trim()==='Add Member'),canManageMembers);
  nodes(tree).find(node=>node.type==='tr'&&typeof node.props.onClick==='function').props.onClick();
  tree=render();assert.equal(nodes(tree).some(node=>node.type==='member-form'),canManageMembers);
  assert.equal(nodes(tree).some(node=>node.type==='profile'),!canManageMembers);
 }
});

test('external member tabs omit assignment columns and member deletion requires confirmation',async()=>{
 const h=hooks();
 const engineer={...skilled,id:3,category:'professional',contactEmail:'engineer@example.com'};
 const contractor={...skilled,id:4,employmentType:'subcontractor'};
 const deleted=[];
 const Team=load('../../components/team/team-browser.tsx',{
  ...mocks,react:h.react,
  '@/lib/workers/actions':{deleteWorkers:async ids=>{
   deleted.push(...ids);
   return deleted.length===1?{error:'Could not delete the member.'}:{success:true};
  }},
 }).TeamBrowser;
 const render=()=>{h.reset();return nodes(Team({...base,members:[...base.members,engineer,contractor]}));};
 for(const tab of ['Engineers & Architects','Subcontractors','Skilled Workers']){
  render().find(node=>node.props?.role==='tab'&&text(node)===tab).props.onClick();
  const headers=render().filter(node=>node.type==='th').map(text);
  assert.ok(!headers.includes('Current task'));
  assert.ok(!headers.includes('Current project'));
  assert.equal(headers.includes('Assignment status'),tab==='Skilled Workers');
  assert.equal(headers.includes('Email'),tab!=='Skilled Workers');
  if(tab==='Engineers & Architects') assert.ok(render().some(node=>node.type==='td'&&text(node)===engineer.contactEmail));
 }
 render().find(node=>node.type==='tr'&&node.props.onClick).props.onClick();
 render().find(node=>node.type==='member-form').props.onDelete();
 assert.deepEqual(deleted,[]);
 await render().find(node=>node.type==='confirm-dialog').props.onConfirm();
 assert.equal(render().find(node=>node.type==='confirm-dialog').props.error,'Could not delete the member.');
 await render().find(node=>node.type==='confirm-dialog').props.onConfirm();
 assert.deepEqual(deleted,[skilled.id,skilled.id]);
 assert.ok(!render().some(node=>node.type==='confirm-dialog'));
});

test('Management shows account email and opens read-only account details',()=>{
 const account={id:member.profileId,role:'foreman',email:'foreman@example.com'};
 for(const canManageMembers of [false,true]){
  const h=hooks();
  const Team=load('../../components/team/team-browser.tsx',{...mocks,react:h.react}).TeamBrowser;
  const render=()=>{h.reset();return nodes(Team({...base,accounts:[account],canManageMembers,accountRoleOptions:['foreman']}));};
  const headers=render().filter(node=>node.type==='th').map(text);
  assert.ok(headers.includes('Email'));
  assert.ok(!headers.some(header=>['Actions','Current task','Current project'].includes(header)));
  assert.ok(render().some(node=>node.type==='td'&&text(node)===account.email));
  render().find(node=>node.type==='tr'&&node.props.onClick).props.onClick();
  const tree=render();
  assert.equal(tree.find(node=>node.type==='modal').props.title,'Profile Details');
  const detail=tree.find(node=>node.type==='account-detail');
  assert.equal(detail.props.account.id,member.profileId);
  assert.equal(detail.props.readOnly,true);
  assert.equal(typeof detail.props.onManageAccount==='function',canManageMembers);
  if(canManageMembers){
   detail.props.onManageAccount();
   assert.equal(render().find(node=>node.type==='modal').props.title,'Manage account');
   assert.equal(render().find(node=>node.type==='account-detail').props.readOnly,false);
  }
 }
});

test('Profile Details uses preloaded sections and renders account fields without interactive inputs',()=>{
 const h=hooks();
 const Detail=load('../../components/accounts/account-detail.tsx',{
  ...mocks,react:{...h.react,useId:()=>':id:',useEffect:effect=>effect()},
  '@/components/ui/list-table':{avatarColor:()=>''},
  '@/lib/auth/roles':{roleLabel:()=> 'Foreman'},
  '@/lib/initials':{initials:()=> 'SF'},
  '@/lib/time-ago':{timeAgo:()=> 'Just now'},
  '@/lib/accounts/actions':{getAccountDetail:()=>assert.fail('read-only profiles use preloaded data')},
 }).AccountDetail;
 const account={id:member.profileId,role:'foreman',status:'active',firstName:'Sample',lastName:'Foreman',email:'foreman@example.com',
  detailPreview:{projects:[{id:1,name:'Sample project',status:'ongoing'}],activity:[{kind:'progress',label:'Updated progress',at:'2026-12-05T09:00:00Z'}]},
  profileAccess:[{id:1,name:'Sample project',level:'edit'}],
 };
 const tree=Detail({account,accounts:[account],readOnly:true,roleOptions:[],isSuperAdmin:false,onClose(){},onManageAccount(){}});
 assert.match(text(tree),/Projects.*Sample project.*Recent activity.*Updated progress.*Access.*View & edit/);
 assert.ok(!nodes(tree).some(node=>['input','select','textarea'].includes(node.type)));
 assert.doesNotMatch(text(tree),/Password & sign-in|Loading/);
 assert.ok(nodes(tree).some(node=>node.type==='button'&&text(node)==='Manage account'));
});

test('Skilled Workers shows one ongoing badge and keeps assignment details in the profile',()=>{
 const h=hooks();
 const Team=load('../../components/team/team-browser.tsx',{...mocks,react:h.react}).TeamBrowser;
 const assignments=[1,2].map(itemId=>({workerId:2,kind:'task',itemId,itemName:`Task ${itemId}`,projectId:1,projectName:'Test Project',open:true,useStatus:'ongoing'}));
 const render=()=>{h.reset();return Team({...base,assignments,canManageMembers:false,canManageGroups:false});};
 const tabs=nodes(render()).filter(node=>node.props?.role==='tab');
 tabs.find(node=>text(node).includes('Skilled Workers')).props.onClick();
 const team=render();
 assert.equal(nodes(team).filter(node=>node.type==='usage-badge'&&node.props.status==='ongoing').length,1);
 assert.match(text(team),/Assignment status/);
 assert.doesNotMatch(text(team),/Task 1|Task 2|Current task|Current project/);
 nodes(team).find(node=>node.type==='tr'&&typeof node.props.onClick==='function').props.onClick();
 assert.equal(nodes(render()).find(node=>node.type==='profile').props.assignments.length,2);
});
