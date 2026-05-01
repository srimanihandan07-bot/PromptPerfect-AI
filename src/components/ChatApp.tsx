import React, { useState, useEffect, useRef } from 'react';
import { 
  collection, 
  query, 
  orderBy, 
  onSnapshot, 
  addDoc, 
  serverTimestamp, 
  doc, 
  updateDoc,
  getDocFromServer,
  where
} from 'firebase/firestore';
import { db, auth, signInWithGoogle } from '../lib/firebase';
import { getGeminiResponse, optimizePrompt, MODERATION_SYSTEM_PROMPT } from '../lib/gemini';
import { Message, Conversation, UserProfile } from '../types';
import ReactMarkdown from 'react-markdown';
import { Send, Plus, MessageSquare, User, LogOut, Loader2, Sparkles, ShieldCheck } from 'lucide-react';
import { cn } from '../lib/utils';
import { format } from 'date-fns';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export default function ChatApp() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auth & Connection Check
  useEffect(() => {
    const testConn = async () => {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (e) {
        // Expected if collection is empty or document missing
      }
    };
    testConn();

    const unsubscribe = auth.onAuthStateChanged((currUser) => {
      if (currUser) {
        setUser({
          uid: currUser.uid,
          email: currUser.email,
          displayName: currUser.displayName,
          photoURL: currUser.photoURL,
        });
      } else {
        setUser(null);
      }
    });
    return unsubscribe;
  }, []);

  // Fetch Conversations
  useEffect(() => {
    if (!user) return;
    const path = 'conversations';
    const q = query(
      collection(db, path),
      where('userId', '==', user.uid),
      orderBy('updatedAt', 'desc')
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const convs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Conversation));
      setConversations(convs);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    });
    return unsubscribe;
  }, [user]);

  // Fetch Messages for active conversation
  useEffect(() => {
    if (!activeConvId) {
      setMessages([]);
      return;
    }
    const path = `conversations/${activeConvId}/messages`;
    const q = query(
      collection(db, path),
      orderBy('createdAt', 'asc')
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      setMessages(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Message)));
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    });
    return unsubscribe;
  }, [activeConvId]);

  // Scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleCreateConversation = async () => {
    if (!user) return;
    const path = 'conversations';
    try {
      const newDoc = await addDoc(collection(db, path), {
        userId: user.uid,
        title: 'New Conversation',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setActiveConvId(newDoc.id);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim() || !user || isLoading) return;

    let convId = activeConvId;
    if (!convId) {
      const path = 'conversations';
      try {
        const newDoc = await addDoc(collection(db, path), {
          userId: user.uid,
          title: input.slice(0, 30) + (input.length > 30 ? '...' : ''),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        convId = newDoc.id;
        setActiveConvId(convId);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
        return;
      }
    }

    const userMessage = input;
    setInput('');
    setIsLoading(true);

    try {
      const msgPath = `conversations/${convId}/messages`;
      // 1. Add user message to Firestore
      await addDoc(collection(db, msgPath), {
        role: 'user',
        content: userMessage,
        createdAt: serverTimestamp(),
      });

      // Update conversation timestamp
      await updateDoc(doc(db, 'conversations', convId), {
        updatedAt: serverTimestamp()
      });

      // 2. Prepare context for Gemini (Memory)
      const context = messages.slice(-10).map(m => ({ role: m.role, content: m.content }));
      context.push({ role: 'user', content: userMessage });

      // 3. Get AI Response with Moderation
      const response = await getGeminiResponse(context, MODERATION_SYSTEM_PROMPT);

      // 4. Add AI message to Firestore
      await addDoc(collection(db, msgPath), {
        role: 'assistant',
        content: response,
        createdAt: serverTimestamp(),
      });

    } catch (error) {
      console.error("Failed to send message:", error);
      // We don't necessarily want to crash the whole app on AI failure, 
      // but if firestore fails it's handled in sub-calls
    } finally {
      setIsLoading(false);
    }
  };

  const handleOptimizePrompt = async () => {
    if (!input.trim() || isOptimizing) return;
    setIsOptimizing(true);
    try {
      const optimized = await optimizePrompt(input);
      setInput(optimized);
    } finally {
      setIsOptimizing(false);
    }
  };

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-[#0A0A0B] text-white p-4">
        <div className="max-w-md w-full space-y-8 text-center">
          <div className="flex justify-center">
            <div className="bg-gradient-to-tr from-blue-600 to-indigo-600 p-4 rounded-2xl shadow-2xl shadow-blue-500/20">
              <Sparkles className="w-12 h-12 text-white" />
            </div>
          </div>
          <div>
            <h1 className="mt-6 text-4xl font-bold tracking-tight">PromptPerfect AI</h1>
            <p className="mt-2 text-gray-400">
              The smart chatbot that remembers your context, secures your safety, and perfects your prompts.
            </p>
          </div>
          <button
            onClick={signInWithGoogle}
            className="w-full flex items-center justify-center gap-3 bg-white text-black font-semibold py-4 px-8 rounded-xl hover:bg-gray-100 transition-all duration-200 shadow-xl group"
          >
            <User className="w-5 h-5 group-hover:scale-110 transition-transform" />
            Sign in with Google
          </button>
          <div className="pt-8 grid grid-cols-1 gap-4 text-sm text-gray-500 text-left">
            <div className="flex items-start gap-3 bg-[#161618] p-4 rounded-xl border border-white/5">
              <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0" />
              <div>
                <p className="text-gray-300 font-medium">Strong Moderation</p>
                <p>Advanced filters to prevent harmful or inappropriate content.</p>
              </div>
            </div>
            <div className="flex items-start gap-3 bg-[#161618] p-4 rounded-xl border border-white/5">
              <MessageSquare className="w-5 h-5 text-blue-500 shrink-0" />
              <div>
                <p className="text-gray-300 font-medium">Memory Retention</p>
                <p>Remembers past conversations for consistent context.</p>
              </div>
            </div>
             <div className="flex items-start gap-3 bg-[#161618] p-4 rounded-xl border border-white/5">
              <Sparkles className="w-5 h-5 text-purple-500 shrink-0" />
              <div>
                <p className="text-gray-300 font-medium">Prompt Engineering</p>
                <p>Transforms raw ideas into structured, high-quality prompts.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-[#0A0A0B] text-gray-200 overflow-hidden font-sans">
      {/* Sidebar - Memory Access */}
      <aside className={cn(
        "bg-[#161618] border-r border-white/5 transition-all duration-300 flex flex-col",
        isSidebarOpen ? "w-80" : "w-0 -translate-x-full lg:w-0"
      )}>
        <div className="p-4 flex items-center justify-between border-b border-white/5">
          <h2 className="font-bold text-lg flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-blue-500" />
            History
          </h2>
          <button 
            onClick={handleCreateConversation}
            className="p-2 hover:bg-white/5 rounded-lg transition-colors text-blue-400"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>
        
        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {conversations.map((conv) => (
            <button
              key={conv.id}
              onClick={() => setActiveConvId(conv.id)}
              className={cn(
                "w-full text-left p-3 rounded-xl transition-all duration-200 flex items-center gap-3 text-sm",
                activeConvId === conv.id 
                  ? "bg-blue-600/10 text-blue-400 border border-blue-500/20" 
                  : "hover:bg-white/5 text-gray-400 hover:text-gray-200 border border-transparent"
              )}
            >
              <MessageSquare className="w-4 h-4 shrink-0" />
              <div className="truncate font-medium">{conv.title}</div>
            </button>
          ))}
          {conversations.length === 0 && (
            <div className="text-center py-10 text-gray-600 text-sm italic">
              No conversations yet.
            </div>
          )}
        </div>

        <div className="p-4 border-t border-white/5 space-y-4">
          <div className="flex items-center gap-3 px-2">
            <img src={user.photoURL || `https://api.dicebear.com/7.x/avataaars/svg?seed=${user.uid}`} className="w-8 h-8 rounded-full bg-blue-600/20" />
            <div className="flex-1 truncate">
              <p className="text-sm font-medium truncate">{user.displayName}</p>
              <p className="text-xs text-gray-500 truncate">{user.email}</p>
            </div>
            <button onClick={() => auth.signOut()} className="text-gray-500 hover:text-red-400">
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Chat Area */}
      <main className="flex-1 flex flex-col relative h-full">
        {/* Header */}
        <header className="h-16 flex items-center justify-between px-6 border-b border-white/5 bg-[#0A0A0B]/80 backdrop-blur-md sticky top-0 z-10">
          <div className="flex items-center gap-4">
             <button 
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="lg:block p-2 hover:bg-white/5 rounded-lg text-gray-400"
            >
              <MessageSquare className="w-5 h-5" />
            </button>
            <h1 className="font-bold tracking-tight text-white flex items-center gap-2">
              PromptPerfect AI
              <span className="text-[10px] bg-blue-500/10 text-blue-500 px-1.5 py-0.5 rounded border border-blue-500/20 uppercase tracking-widest">v2.0</span>
            </h1>
          </div>
          <div className="flex items-center gap-2 text-xs font-medium text-emerald-500 bg-emerald-500/5 px-3 py-1.5 rounded-full border border-emerald-500/20">
            <ShieldCheck className="w-3.5 h-3.5" />
            Moderation Active
          </div>
        </header>

        {/* Message View */}
        <div className="flex-1 overflow-y-auto px-4 py-8 lg:px-0">
          <div className="max-w-3xl mx-auto space-y-8 pb-10">
            {messages.length === 0 && !activeConvId && (
              <div className="flex flex-col items-center justify-center py-20 text-center space-y-6">
                <div className="w-20 h-20 bg-white/5 rounded-full flex items-center justify-center animate-pulse">
                  <Sparkles className="w-10 h-10 text-gray-700" />
                </div>
                <div>
                  <h3 className="text-2xl font-bold text-white">How can I help you today?</h3>
                  <p className="text-gray-500 mt-2 max-w-sm">
                    Enter any idea, and I'll convert it into a perfect prompt before answering with full context memory.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 w-full max-w-lg">
                   {['Write a creative story', 'Explain quantum physics', 'Coding assistance', 'Help me plan a trip'].map(suggestion => (
                     <button 
                      key={suggestion}
                      onClick={() => setInput(suggestion)}
                      className="text-left p-4 bg-[#161618] hover:bg-[#1C1C1F] border border-white/5 rounded-xl transition-all text-sm text-gray-400 hover:text-white"
                     >
                       {suggestion}
                     </button>
                   ))}
                </div>
              </div>
            )}
            {messages.map((message) => (
              <div 
                key={message.id} 
                className={cn(
                  "flex gap-4 group animate-in fade-in slide-in-from-bottom-4 duration-300",
                  message.role === 'assistant' ? "flex-row" : "flex-row-reverse"
                )}
              >
                <div className={cn(
                  "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 shadow-lg",
                  message.role === 'assistant' ? "bg-blue-600" : "bg-gray-800"
                )}>
                  {message.role === 'assistant' ? <Sparkles className="w-4 h-4 text-white" /> : <User className="w-4 h-4 text-gray-400" />}
                </div>
                <div className={cn(
                  "max-w-[85%] space-y-2",
                  message.role === 'assistant' ? "items-start" : "items-end"
                )}>
                  <div className={cn(
                    "p-4 rounded-2xl text-[15px] leading-relaxed shadow-sm",
                    message.role === 'assistant' 
                      ? "bg-[#161618] text-gray-200 border border-white/5" 
                      : "bg-blue-600 text-white"
                  )}>
                    <div className="prose prose-invert prose-sm max-w-none prose-p:leading-relaxed prose-pre:bg-black/40 prose-pre:border prose-pre:border-white/10">
                      <ReactMarkdown>{message.content}</ReactMarkdown>
                    </div>
                  </div>
                  <div className="text-[10px] text-gray-600 font-mono flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    {message.createdAt ? format(message.createdAt.toDate(), 'HH:mm') : 'Just now'}
                  </div>
                </div>
              </div>
            ))}
            {isLoading && (
              <div className="flex gap-4 items-start">
                <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center animate-pulse">
                  <Loader2 className="w-4 h-4 text-white animate-spin" />
                </div>
                <div className="bg-[#161618] p-4 rounded-2xl border border-white/5">
                  <div className="flex gap-1">
                    <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce [animation-delay:-0.3s]"></div>
                    <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce [animation-delay:-0.15s]"></div>
                    <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce"></div>
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Input Area */}
        <div className="p-4 lg:p-8 bg-gradient-to-t from-[#0A0A0B] via-[#0A0A0B] to-transparent">
          <div className="max-w-3xl mx-auto">
            <form 
              onSubmit={handleSendMessage}
              className="relative group bg-[#161618] border border-white/10 hover:border-blue-500/50 rounded-2xl transition-all duration-300 shadow-2xl overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20"
            >
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Message PromptPerfect AI..."
                rows={1}
                className="w-full bg-transparent px-5 pt-4 pb-12 outline-none text-gray-200 placeholder-gray-600 resize-none max-h-48 scrollbar-hide"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
              />
              
              <div className="absolute bottom-3 left-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleOptimizePrompt}
                  disabled={isOptimizing || !input.trim()}
                  className={cn(
                    "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all duration-200",
                    isOptimizing 
                      ? "bg-blue-600 text-white animate-pulse" 
                      : "bg-blue-600/10 text-blue-500 hover:bg-blue-600/20 border border-blue-500/20"
                  )}
                  title="Transform into Perfect Prompt"
                >
                  <Sparkles className="w-3 h-3" />
                  {isOptimizing ? "Engineering..." : "Perfect Prompt"}
                </button>
              </div>

              <div className="absolute bottom-3 right-4 flex items-center gap-2">
                 <button
                  type="submit"
                  disabled={!input.trim() || isLoading}
                  className="p-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-30 disabled:hover:bg-blue-600 text-white rounded-xl transition-all shadow-lg hover:scale-105 active:scale-95"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </form>
            <p className="mt-3 text-[10px] text-gray-500 text-center">
              AI can make mistakes. PromptPerfect AI uses strong moderation to ensure a safe experience.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
