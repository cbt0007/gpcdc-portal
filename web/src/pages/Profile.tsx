import { Me } from '../api';
import { signOut } from '../auth';

const ROLE: Record<string, string> = { viewer: 'Viewer', submitter: 'Submitter', manager: 'Manager', director: 'Director', admin: 'Admin' };

export default function Profile({ me }: { me: Me }) {
  const u = me.user;
  return (
    <>
      <h1>My profile</h1>
      {u.kind === 'outside' ? <div className="card">
        <h2 className="first">Your account</h2>
        <dl className="kv"><dt>Name</dt><dd>{u.display_name}</dd><dt>Email</dt><dd>{u.email}</dd><dt>Access</dt><dd>{u.permissions.length ? u.permissions.map(p => p.replace(/_/g, ' ')).join(', ') : 'Nothing switched on yet'}</dd></dl>
        <p className="note">This is an outside account. {u.permissions.length ? 'To change your password, ask the person who invited you for a new invite link.' : 'The person who invited you still needs to switch on what you should see.'}</p>
      </div> : <><div className="card">
        <h2 className="first">From your employee record</h2>
        <dl className="kv">
          <dt>Name</dt><dd>{u.display_name}</dd>
          <dt>Email</dt><dd>{u.email}</dd>
          <dt>Title</dt><dd>{u.title ?? 'Not set'}</dd>
          <dt>Location</dt><dd>{u.location ?? 'Not set'}</dd>
          <dt>Reports to</dt><dd>{u.manager_name ?? 'Not set'}</dd>
        </dl>
        <p className="note">These come from BambooHR and Microsoft. Changes go through a profile change request.</p>
      </div>
      <div className="card">
        <h2 className="first">In the portal</h2>
        <dl className="kv">
          <dt>Role</dt><dd>{ROLE[u.role]}</dd>
          <dt>Extra access</dt><dd>{u.permissions.length ? u.permissions.map(p => p.replace(/_/g, ' ')).join(', ') : 'None'}</dd>
        </dl>
      </div></>}
      <button className="btn alt" onClick={() => signOut()}>Sign out</button>
    </>
  );
}
