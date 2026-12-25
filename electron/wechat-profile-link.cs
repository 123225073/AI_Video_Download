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
  static AutomationElement ActiveFeed(Candidate t,AutomationElement original) {
    AutomationElement found=null;
    var condition=new AndCondition(NamedType(ControlType.Document,"视频号"),new PropertyCondition(AutomationElement.AutomationIdProperty,"RootWebArea"));
    foreach(AutomationElement doc in t.Root.FindAll(TreeScope.Descendants,condition)){
      if(!VideoDocument(t,doc))continue;
      // A previous player can remain visible in a separate docked pane.
      // Only the new player inside the source profile's tab group qualifies.
      var strip=ProfileStrip(t,doc);
      if(strip==null||!Automation.Compare(strip,original))continue;
      if(found!=null)return null;
      found=doc;
    }
    return found;
  }
  // Explicit read/collection only. Some docked players return to a compact
  // author grid on /feed, not /profile. Only the native author button above
  // multiple covers is eligible. Never open a playing video's share controls.
  static bool AuthorButton(string value,string author){
    return Regex.IsMatch(value??"",@"\A"+Regex.Escape(author)+@"(?:\s+已认证)?(?:\s+\d+(?:\.\d+)?[万亿]?\+?\s*[个位]朋友关注)?\z");
  }
  static bool PreviewEligibility(int headers,int covers){return headers==1&&covers>=2;}
  static Candidate UniquePreview(string author,out bool ambiguous){
    ambiguous=Previews.Count>8;
    if(ambiguous)return null;
    Candidate selected=null;
    foreach(var preview in Previews){
      if(PreviewHeader(preview,author)==null)continue;
      if(selected!=null){ambiguous=true;return null;}
      selected=preview;
    }
    return selected;
  }
  static AutomationElement PreviewHeader(Candidate t,string author){
    var doc=t.Document;
    if(!VideoDocument(t,doc))return null;
    var filter=new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
      new PropertyCondition(AutomationElement.ProcessIdProperty,doc.Current.ProcessId));
    int covers=0,headers=0;
    AutomationElement header=null;
    foreach(AutomationElement button in doc.FindAll(TreeScope.Descendants,filter)){
      var name=button.Current.Name;
      if(CardLabel(name)!=null)covers++;
      if(!AuthorButton(name,author)||button.Current.IsOffscreen||!button.Current.IsEnabled)continue;
      if(covers>0)return null;
      headers++;header=button;
    }
    return PreviewEligibility(headers,covers)?header:null;
  }
  static bool OpenAuthorGrid(Candidate t,string author){
    var header=PreviewHeader(t,author);
    if(header==null||!VideoDocument(t,t.Document)||!AuthorButton(header.Current.Name,author)||!Invoke(header))return false;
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
    // Older builds expose a named pane, others expose a native UIA Tab.
    // The fallback must also pass the signed-owner, native, and paired
    // "更多/关闭" checks. Never fall back if a known strip is ambiguous.
    var strips=t.Root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"view_22"));
    bool semantic=strips.Count==0;
    if(semantic)strips=t.Root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Tab));
    if(strips.Count>12)return null;
    foreach(AutomationElement strip in strips){
      if(!strip.Current.IsEnabled||strip.Current.IsOffscreen||!OutsideDocument(strip,t.Root))continue;
      int pid=strip.Current.ProcessId;
      if(pid!=(int)t.Process&&!DocumentOwner(t.Process,pid))continue;
      if(semantic&&CloseInStrip(t,strip)==null)continue;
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
    return CloseInStrip(t,strip);
  }
  static AutomationElement CloseInStrip(Candidate t,AutomationElement strip){
    var closeType=NamedType(ControlType.Button,"关闭");
    var button=SingleVisible(strip,closeType);
    // When all tabs expose a close button, require an explicit, unique
    // selected tab. A visual position or button order cannot identify it.
    if(button==null){
      var selected=SingleVisible(strip,new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.TabItem),
        new PropertyCondition(SelectionItemPattern.IsSelectedProperty,true)));
      if(selected==null||selected.Current.ProcessId!=strip.Current.ProcessId||!OutsideDocument(selected,t.Root))return null;
      button=SingleVisible(selected,closeType);
    }
    if(button==null||button.Current.ProcessId!=strip.Current.ProcessId||!OutsideDocument(button,t.Root))return null;
    var pane=TreeWalker.ControlViewWalker.GetParent(button);
    if(pane==null||Buttons(pane,"更多",false).Count!=1||Buttons(pane,"关闭",false).Count!=1)return null;
    return button;
  }
  // The menu command can clear the clipboard before publishing the URL.
  // Delayed rendering can also change the sequence during the first read.
  static string PollLink(uint before,Func<uint> sequence,Func<string> sample,Func<bool> retry){
    if(before==0)return null;
    do{
      uint current=sequence();
      if(current==0||current==before)continue;
      try{
        var value=sample();
        if(sequence()==current&&value!=null&&value.Length<=127&&
           Regex.IsMatch(value,@"\Ahttps://weixin\.qq\.com/sph/[a-zA-Z0-9_-]{1,100}/?\z"))return value;
      }catch(ExternalException){} // transient clipboard contention
    }while(retry());
    return null;
  }
  static string PublicLink(uint before) {
    string link=null;
    var reader=new Thread(()=>{
      try{
        var timer=System.Diagnostics.Stopwatch.StartNew();
        link=PollLink(before,GetClipboardSequenceNumber,System.Windows.Forms.Clipboard.GetText,
          ()=>{Thread.Sleep(80);return timer.ElapsedMilliseconds<4500;});
      }catch{}
    });
    reader.IsBackground=true;reader.SetApartmentState(ApartmentState.STA);reader.Start();
    return reader.Join(5100)?link:null;
  }
  static AutomationElement UniqueCard(AutomationElement doc,string card){
    var filter=new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
      new PropertyCondition(AutomationElement.ProcessIdProperty,doc.Current.ProcessId));
    AutomationElement result=null;
    foreach(AutomationElement button in doc.FindAll(TreeScope.Descendants,filter)){
      if(CardLabel(button.Current.Name)!=card)continue;
      if(result!=null)return null;
      result=button;
    }
    return result;
  }
  static object CopyProfileLink(Candidate t,string author,string expected,string card){
    string id;
    if(!ActiveWindow(t)||!ProfileDocument(t.Document,author,out id)||id!=expected||t.Document.Current.IsOffscreen||
        String.IsNullOrEmpty(card)||card.Length>512)return CopyFailure("profile");
    var match=Regex.Match(Caption(card),@"\A封面 (?:(?:\d{1,2}):)?\d{1,2}:[0-5]\d (?:推荐 (?:[\d,.]+[万亿wW]?\+?|赞) )?(?:置顶 )?(.{6,})\z");
    if(!match.Success)return CopyFailure("caption");
    var title=match.Groups[1].Value;
    var button=UniqueCard(t.Document,card);
    if(button==null)return CopyFailure("card");
    var original=ProfileStrip(t,t.Document);
    var oldClose=original==null?null:PlayerTabClose(t,t.Document,original);
    if(oldClose==null)return CopyFailure("strip");
    if(button.Current.IsOffscreen||!t.Document.Current.BoundingRectangle.IntersectsWith(button.Current.BoundingRectangle)){
      object scroll;
      if(!button.TryGetCurrentPattern(ScrollItemPattern.Pattern,out scroll))return CopyFailure("scroll");
      ((ScrollItemPattern)scroll).ScrollIntoView();Thread.Sleep(300);
      // Scrolling a virtual grid may recycle the current row's native control.
      if(!ProfileDocument(t.Document,author,out id)||id!=expected)return CopyFailure("profile");
      button=UniqueCard(t.Document,card);
      if(button==null)return CopyFailure("card");
    }
    if(!ActiveWindow(t)||!DocumentOwner(t.Process,t.Document.Current.ProcessId)||
       !ProfileDocument(t.Document,author,out id)||id!=expected||CardLabel(button.Current.Name)!=card||
       button.Current.IsOffscreen||!button.Current.IsEnabled||!Invoke(button))return CopyFailure("open");
    var feed=WaitElement(()=>ActiveFeed(t,original),13500);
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
    // A timeout may leave our new player tab covering the profile. Only
    // return through the exact tab created above, never the original tab.
    var currentClose=PlayerTabClose(t,feed,original);
    var verified=ShareButton(feed,author,title);
    if(currentClose==null||verified==null||!Automation.Compare(close,currentClose)||
       (link==null&&(!Automation.Compare(share,verified)||SingleVisible(feed,menu)!=null))||
       !VideoDocument(t,feed)||!Invoke(close))return CopyFailure(link==null?"no-link":"return");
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
    if(link==null)return CopyFailure("no-link");
    return new {ok=true,status="copied",action="profile-link",link=link};
  }
}
