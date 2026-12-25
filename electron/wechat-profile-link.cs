using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows;

// Deliberately narrow: only the named card of the verified public profile,
// its matching official video, and the literal Copy Link menu command.
// No screen coordinates, keyboard shortcuts, chat APIs or share recipients.
public static partial class FengshaWeChatWindow {
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  static object CopyFailure(string stage){return new {ok=false,status="not-copied",stage=stage};}

  static Condition NamedType(ControlType type,string name){
    return new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,type),
      new PropertyCondition(AutomationElement.NameProperty,name));
  }
  static AutomationElement SingleVisible(AutomationElement root,Condition condition){
    AutomationElement match=null;
    foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,condition)){
      if(el.Current.IsOffscreen||!el.Current.IsEnabled)continue;
      if(match!=null)return null;
      match=el;
    }
    return match;
  }
  static bool ActiveWindow(Candidate target){
    return IsWindowVisible(target.Window)&&!IsIconic(target.Window)&&Owned(target.Window,target.Process);
  }
  static AutomationElement WaitElement(Func<AutomationElement> get,int ms){
    var timer=System.Diagnostics.Stopwatch.StartNew();
    do {
      try{var el=get();if(el!=null)return el;}
      catch(ElementNotAvailableException){}catch(InvalidOperationException){}
      Thread.Sleep(180);
    }while(timer.ElapsedMilliseconds<ms);
    return null;
  }
  static bool VideoDocument(Candidate t,AutomationElement doc) {
    if(!ActiveWindow(t)||doc.Current.IsOffscreen||!DocumentOwner(t.Process,doc.Current.ProcessId))return false;
    string id;string value=DocumentValue(doc);
    if(!LiteDocument(value,false,out id))return false;
    var path=new Uri(value).AbsolutePath.TrimEnd('/');
    return path.EndsWith("/feed",StringComparison.Ordinal)||path.EndsWith("/detail",StringComparison.Ordinal);
  }
  static AutomationElement ActiveFeed(Candidate t) {
    AutomationElement found=null;
    var condition=new AndCondition(NamedType(ControlType.Document,"视频号"),new PropertyCondition(AutomationElement.AutomationIdProperty,"RootWebArea"));
    foreach(AutomationElement doc in t.Root.FindAll(TreeScope.Descendants,condition)){
      if(!VideoDocument(t,doc))continue;
      if(found!=null)return null;
      found=doc;
    }
    return found;
  }
  // Explicit read/collection only. Some docked players return to a compact
  // author grid on /feed, not /profile. Only the native author button above
  // multiple covers is eligible. Never open a playing video's share controls.
  static bool AuthorButton(string value,string author){
    return Regex.IsMatch(value??"",@"\A"+Regex.Escape(author)+@"(?: 已认证)?(?: [\d.,万亿]+个朋友关注)?\z");
  }
  static bool OpenAuthorGrid(Candidate t,string author){
    var doc=t.Document;
    if(!VideoDocument(t,doc))return false;
    var filter=new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
      new PropertyCondition(AutomationElement.ProcessIdProperty,doc.Current.ProcessId));
    int covers=0;
    AutomationElement header=null;
    foreach(AutomationElement button in doc.FindAll(TreeScope.Descendants,filter)){
      var name=button.Current.Name;
      if(name!=null&&Regex.IsMatch(name,@"\A封面\s+(?:\d{1,2}:)?\d{1,2}:\d{2}\s"))covers++;
      if(!AuthorButton(name,author)||button.Current.IsOffscreen||!button.Current.IsEnabled)continue;
      if(header!=null||covers>0)return false;
      header=button;
    }
    if(header==null||covers<2||!VideoDocument(t,doc)||!AuthorButton(header.Current.Name,author)||!Invoke(header))return false;
    return WaitElement(()=>{
      if(!ActiveWindow(t))return null;
      foreach(AutomationElement candidate in t.Root.FindAll(TreeScope.Descendants,NamedType(ControlType.Document,author))){
        string id;
        if(!candidate.Current.IsOffscreen&&DocumentOwner(t.Process,candidate.Current.ProcessId)&&ProfileDocument(candidate,author,out id)
           &&candidate.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button))!=null)return candidate;
      }
      return null;
    },6000)!=null;
  }
  static string Caption(string value) {
    return Regex.Replace(value.Normalize(),@"\s+"," ").Trim();
  }
  static AutomationElement ShareButton(AutomationElement feed,string author,string title){
    var filter=new AndCondition(new PropertyCondition(AutomationElement.ProcessIdProperty,feed.Current.ProcessId),
      new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text),
                      new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button)));
    var viewport=feed.Current.BoundingRectangle;
    bool caption=false,owner=false;
    AutomationElement result=null;
    foreach(AutomationElement element in feed.FindAll(TreeScope.Descendants,filter)){
      var value=element.Current.Name??"";
      if(element.Current.ControlType==ControlType.Text){
        if(Caption(value)==title)caption=true;
        if(caption&&value==author)owner=true;
      }else if(Regex.IsMatch(value,@"^分享(?:[，,].*)?$")){
        var rect=element.Current.BoundingRectangle;
        if(caption&&owner&&element.Current.IsEnabled&&!element.Current.IsOffscreen&&!rect.IsEmpty&&
            viewport.Contains(rect.X+rect.Width/2,rect.Y+rect.Height/2)){
          if(result!=null)return null;
          result=element;
        }
        caption=false;owner=false;
      }
    }
    return result;
  }
  // A new player tab is identified by a different tab strip control. Never
  // invoke a window close button or a tab belonging to another document.
  // A docked profile shares a top-level window with unrelated tab groups.
  // Resolve the nearest native tab group in this document's own pane.
  static AutomationElement ProfileStrip(Candidate t,AutomationElement doc){
    var ancestors=new List<AutomationElement>();
    for(var p=TreeWalker.ControlViewWalker.GetParent(doc);p!=null&&ancestors.Count<24;p=TreeWalker.ControlViewWalker.GetParent(p)){
      ancestors.Add(p);
      if(Automation.Compare(p,t.Root))break;
    }
    AutomationElement best=null;int distance=ancestors.Count;
    var strips=t.Root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"view_22"));
    if(strips.Count>12)return null;
    foreach(AutomationElement strip in strips){
      if(!strip.Current.IsEnabled||strip.Current.IsOffscreen||!OutsideDocument(strip,t.Root))continue;
      int pid=strip.Current.ProcessId;
      if(pid!=(int)t.Process&&!DocumentOwner(t.Process,pid))continue;
      int depth=0;
      for(var q=TreeWalker.ControlViewWalker.GetParent(strip);q!=null&&depth++<24;q=TreeWalker.ControlViewWalker.GetParent(q)){
        int index=ancestors.FindIndex(p=>Automation.Compare(p,q));
        if(index<0)continue;
        if(index==distance)best=null;
        if(index<distance){distance=index;best=strip;}
        break;
      }
    }
    return best;
  }
  static AutomationElement PlayerTabClose(Candidate t,AutomationElement doc,AutomationElement original){
    var strip=ProfileStrip(t,doc);
    if(strip==null||!Automation.Compare(strip,original))return null;
    var button=SingleVisible(strip,NamedType(ControlType.Button,"关闭"));
    if(button==null||button.Current.ProcessId!=strip.Current.ProcessId)return null;
    var pane=TreeWalker.ControlViewWalker.GetParent(button);
    if(pane==null||Buttons(pane,"更多",false).Count!=1||Buttons(pane,"关闭",false).Count!=1)return null;
    return button;
  }
  static string PublicLink(uint before) {
    string link=null;
    var reader=new Thread(()=>{
      try{
        for(int n=0;n<15;n++){
          uint sequence=GetClipboardSequenceNumber();
          if(before!=sequence){
            string value=System.Windows.Forms.Clipboard.GetText();
            if(sequence==GetClipboardSequenceNumber()&&value!=null&&Regex.IsMatch(value,@"\Ahttps://weixin\.qq\.com/sph/[a-zA-Z0-9_-]{1,100}/?\z"))link=value;
            break;
          }
          Thread.Sleep(80);
        }
      }catch{}
    });
    reader.IsBackground=true;reader.SetApartmentState(ApartmentState.STA);reader.Start();
    return reader.Join(1800)?link:null;
  }
  static object CopyProfileLink(Candidate t,string author,string expected,string card){
    string id;
    if(!ActiveWindow(t)||!ProfileDocument(t.Document,author,out id)||id!=expected||t.Document.Current.IsOffscreen||
        String.IsNullOrEmpty(card)||card.Length>512)return CopyFailure("profile");
    var match=Regex.Match(Caption(card),@"\A封面 (?:(?:\d{1,2}):)?\d{1,2}:[0-5]\d (?:推荐 (?:[\d,.]+[万亿wW]?\+?|赞) )?(?:置顶 )?(.{6,})\z");
    if(!match.Success)return CopyFailure("caption");
    var title=match.Groups[1].Value;
    var cards=t.Document.FindAll(TreeScope.Descendants,NamedType(ControlType.Button,card));
    if(cards.Count!=1||cards[0].Current.ProcessId!=t.Document.Current.ProcessId)return CopyFailure("card");
    var button=cards[0];
    var original=ProfileStrip(t,t.Document);
    var oldClose=original==null?null:PlayerTabClose(t,t.Document,original);
    if(oldClose==null)return CopyFailure("strip");
    if(button.Current.IsOffscreen||!t.Document.Current.BoundingRectangle.IntersectsWith(button.Current.BoundingRectangle)){
      object scroll;
      if(!button.TryGetCurrentPattern(ScrollItemPattern.Pattern,out scroll))return CopyFailure("scroll");
      ((ScrollItemPattern)scroll).ScrollIntoView();Thread.Sleep(300);
    }
    if(!ActiveWindow(t)||!ProfileDocument(t.Document,author,out id)||id!=expected||button.Current.Name!=card||
       button.Current.IsOffscreen||!Invoke(button))return CopyFailure("open");
    var feed=WaitElement(()=>ActiveFeed(t),13500);
    if(feed==null)return CopyFailure("feed");
    var share=WaitElement(()=>ShareButton(feed,author,title),6500);
    if(share==null||!VideoDocument(t,feed))return CopyFailure("verify-title");
    var close=PlayerTabClose(t,feed,original);
    if(close==null||Automation.Compare(close,oldClose))return CopyFailure("new-tab");
    var menu=NamedType(ControlType.MenuItem,"复制链接");
    if(SingleVisible(feed,menu)!=null)return CopyFailure("opened");
    object pattern;
    if(share.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pattern)) {
      var expand=(ExpandCollapsePattern)pattern;
      if(expand.Current.ExpandCollapseState!=ExpandCollapseState.Collapsed)return CopyFailure("expanded");
      expand.Expand();
    }else if(!Invoke(share))return CopyFailure("invoke-share");
    var copy=WaitElement(()=>SingleVisible(feed,menu),1800);
    var stillSelected=ShareButton(feed,author,title);
    if(stillSelected==null||copy==null||copy.Current.ProcessId!=feed.Current.ProcessId||!VideoDocument(t,feed)||
        !Automation.Compare(share,stillSelected))return CopyFailure("menu");
    var before=GetClipboardSequenceNumber();
    if(!Invoke(copy))return CopyFailure("copy");
    string link=PublicLink(before);
    if(link==null)return CopyFailure("no-link");
    var currentClose=PlayerTabClose(t,feed,original);
    if(currentClose==null||!VideoDocument(t,feed)||!Automation.Compare(close,currentClose)||
       ShareButton(feed,author,title)==null||!Invoke(close))return CopyFailure("return");
    // Two nested web areas may have the same label. Wait for the actual profile
    // to return, never a same-named outer document or an unrelated tab.
    WaitElement(()=>{
      if(!ActiveWindow(t))return null;
      foreach(AutomationElement doc in t.Root.FindAll(TreeScope.Descendants,NamedType(ControlType.Document,author))){
        string returned;
        if(!doc.Current.IsOffscreen&&DocumentOwner(t.Process,doc.Current.ProcessId)&&ProfileDocument(doc,author,out returned)&&returned==expected)return doc;
      }
      return null;
    },3000);
    return new {ok=true,status="copied",action="profile-link",link=link};
  }
}
