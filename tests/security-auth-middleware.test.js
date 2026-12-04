jest.mock('../src/lib/prisma',()=>({}));
jest.mock('../src/lib/jwtSecret',()=>()=> 'test-secret');
jest.mock('../src/services/session.service',()=>({findActiveSession:jest.fn(),touchSession:jest.fn()}));
const jwt=require('jsonwebtoken');
const {auth}=require('../src/middleware/authMiddleware');
const sessions=require('../src/services/session.service');
test('invalid/revoked cookie sessions receive 401, stable code, cleared cookie and no renewal',async()=>{
  const token=jwt.sign({user_id:'u',role:'customer'},'test-secret');
  const {SESSION_COOKIE_NAME}=process.env;
  const req={headers:{cookie:`${SESSION_COOKIE_NAME || 'crisbar_session'}=${token}`,authorization:`Bearer ${token}`}};
  const res={status:jest.fn().mockReturnThis(),json:jest.fn(),clearCookie:jest.fn(),cookie:jest.fn()};
  sessions.findActiveSession.mockResolvedValue(null);
  await auth(req,res,jest.fn());
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({code:'SESSION_INVALID'}));
  expect(res.clearCookie).toHaveBeenCalled();
  expect(sessions.touchSession).not.toHaveBeenCalled();
});
